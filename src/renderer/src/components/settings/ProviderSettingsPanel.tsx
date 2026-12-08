/**
 * Settings → Provider (specs/provider-settings.md): where models run, which model answers, and how it is sampled.
 * Replaces the Model and Backend tabs. Visual source of truth: specs/designs/provider-settings-mockups.html.
 *
 * `active` is the provider the main process is running (read once per mount); `form.backendProvider` is the
 * selection. They differ only until Save & Restart. Saving goes through runProviderSave, which picks one path per
 * field class (persist only, LM Studio reload, restart). The Request preview is samplingPayload, the same function
 * ChatService builds the request with.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { AlertTriangle, ChevronDown, Cloud, Cpu, Eye, EyeOff, RefreshCw, RotateCcw, Type, Image, AudioLines, Video, FileText } from 'lucide-react'
import { SELECTABLE_PROVIDERS, type BackendProvider, type AvailableModel, type OpenRouterReasoningEffort } from '../../../../shared/types'
import { SAMPLING_SUPPORT, samplingPayload, type SamplingSettings } from '../../../../shared/providerParams'
import { requiresRestart, savePlan, FIELD_CLASS, type ProviderField } from '../../../../shared/restartRequirements'
import { runProviderSave } from '../../lib/providerSave'
import { AGENT_ROUNDS_MAX, AGENT_ROUNDS_MIN, agentRoundLimit, agentSpendCap } from '../../../../shared/agentLimits'
import { useProviderDaemon } from '../../hooks/useProviderDaemon'
import { useLmsLoadState } from '../../hooks/useLmsLoad'
import { CACHE_TYPE_CHOICES, DEFAULT_DRAFT_TOKENS, DRAFT_TOKEN_CHOICES, LMS_FORM_KEYS, PILL_LABEL, TTL_CHOICES, cacheTypeRatio, fmtGiB, lmsFormFields, lmsSettingsFromForm, type LmsLoadSettingsMap, type LmsModelFormat } from '../../../../shared/lmsLoad'
import { useModelStore } from '../../store/ModelStore'
import './providerSettings.css'

const PRESETS = [4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288]
const MIN_CTX = 4096
const MAX_CTX = 524288
const PROMPT_MAX = 6000
const OLLAMA_LOCAL = 'http://localhost:11434'
const OLLAMA_CLOUD = 'https://ollama.com'

const NAME: Record<BackendProvider, string> = { lmstudio: 'LM Studio', ollama: 'Ollama', mtplx: 'MTPLX', openrouter: 'OpenRouter', nvidia: 'NVIDIA Build' }
const KIND: Record<BackendProvider, string> = { lmstudio: 'Local', ollama: 'Local/Cloud', mtplx: 'Local', openrouter: 'Cloud', nvidia: 'Cloud · API key' }
/** The setting that names the request model for providers whose model is a saved slug. */
const SLUG: Partial<Record<BackendProvider, 'ollamaModel' | 'openrouterModel' | 'mtplxModel'>> = { ollama: 'ollamaModel', openrouter: 'openrouterModel', mtplx: 'mtplxModel' }

const FOOTER_MSG: Record<BackendProvider, string> = {
  lmstudio: 'Changing context length, model, GPU offload or load settings reloads the model. Everything else saves instantly.',
  ollama: 'Changes apply on the next request.',
  mtplx: 'Changes apply on the next request.',
  openrouter: 'Model and reasoning changes apply instantly. No restart needed.',
  nvidia: 'Changes apply on the next request.',
}

const fmtCtx = (n: number) => (n >= 1024 ? `${Math.round(n / 1024)}K` : String(n))
const clampCtx = (n: number) => Math.max(MIN_CTX, Math.min(MAX_CTX, n))

/** The form: settings keys, flat (restartRequirements' ProviderForm). */
type Form = Record<string, any> & { backendProvider: BackendProvider }

/** A range input whose value commits 50 ms after the last move (or on release), so dragging does not re-render the panel. */
function DebouncedSlider({ value, min, max, step, disabled, onChange, label }: {
  value: number; min: number; max: number; step: number; disabled: boolean; onChange: (v: number) => void; label: string
}) {
  const [local, setLocal] = useState(value)
  const dragging = useRef(false)
  const timer = useRef<number | null>(null)
  useEffect(() => { if (!dragging.current) setLocal(value) }, [value])
  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current) }, [])
  const commit = (v: number) => { if (timer.current !== null) clearTimeout(timer.current); timer.current = null; onChange(v) }
  return (
    <input
      type="range" aria-label={label} className="ui-range" min={min} max={max} step={step} value={local} disabled={disabled}
      style={{ ['--p' as string]: `${((local - min) / (max - min)) * 100}%` } as CSSProperties}
      onChange={(e) => {
        const v = Number(e.target.value)
        setLocal(v)
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = window.setTimeout(() => { timer.current = null; onChange(v) }, 50)
      }}
      onMouseDown={() => { dragging.current = true }}
      onMouseUp={() => { dragging.current = false; commit(local) }}
      onTouchStart={() => { dragging.current = true }}
      onTouchEnd={() => { dragging.current = false; commit(local) }}
    />
  )
}

/** The slider's far right: Unlimited (saved as null). */
const ROUNDS_UNLIMITED = AGENT_ROUNDS_MAX + 10

/**
 * Agent limits (specs/agent-harness-reliability.md 5.6, H5; mockup card 1): one value each for every provider. Saved at
 * once through settings:saveGeneration (read per turn): never the Save button, a restart or a model reload, so it stays
 * usable while a provider restart is pending.
 */
function AgentLimitsCard({ provider, rounds: savedRounds, budget: savedBudget }: { provider: BackendProvider; rounds: number | null; budget: number | null }) {
  const [rounds, setRounds] = useState<number | null>(savedRounds)
  const [budget, setBudget] = useState(savedBudget === null ? '' : String(savedBudget))
  const lastBudget = useRef<number | null>(savedBudget)
  useEffect(() => { setRounds(savedRounds) }, [savedRounds])
  useEffect(() => { setBudget(savedBudget === null ? '' : String(savedBudget)); lastBudget.current = savedBudget }, [savedBudget])
  const save = (patch: { agentMaxToolRounds?: number | null; agentTurnBudgetUsd?: number | null }) => {
    void window.api.saveGenerationSettings(patch).catch((e: unknown) => console.warn('[Settings] agent limits not saved:', e))
  }
  const commitBudget = () => {
    const value = budget.trim() === '' ? null : agentSpendCap(Number(budget))
    if (value === lastBudget.current) return
    lastBudget.current = value
    save({ agentTurnBudgetUsd: value })
  }
  const cloud = provider === 'openrouter'
  return (
    <section className="ps-card" aria-label="Agent limits">
      <h2>Agent limits</h2>
      <div className="ps-row"><span>Tool rounds per turn</span><span className="ps-mono" style={{ fontSize: 11, color: '#cfcfcf' }}>{rounds === null ? 'Unlimited' : rounds}</span></div>
      <DebouncedSlider
        label="Tool rounds per turn" min={AGENT_ROUNDS_MIN} max={ROUNDS_UNLIMITED} step={10} value={rounds ?? ROUNDS_UNLIMITED} disabled={false}
        onChange={(v) => { const next = v >= ROUNDS_UNLIMITED ? null : v; setRounds(next); save({ agentMaxToolRounds: next }) }}
      />
      <p className="ps-hint">A round is one model reply that calls tools. At the limit the agent pauses and you can continue. The far right is Unlimited: Stop, the context window and the no-progress check still apply.</p>
      <div className="ps-row" style={{ marginTop: 6 }}><span>Spend cap per turn (USD)</span>{!cloud && <span className="ps-hint">Not used by {NAME[provider]}</span>}</div>
      <input
        aria-label="Spend cap per turn (USD)" type="number" min={0} step={0.05} className="ps-field" placeholder="No cap" value={budget}
        disabled={!cloud} style={cloud ? { width: 140 } : { width: 140, opacity: 0.5 }}
        onChange={(e) => setBudget(e.target.value)} onBlur={commitBudget}
        onKeyDown={(e) => { if (e.key === 'Enter') commitBudget() }}
      />
      <p className="ps-hint">OpenRouter only, from its reported cost. Empty means no cap. Both apply from the next turn, with no restart or model reload.</p>
    </section>
  )
}

/** Default / On / Off: undefined = LM Studio default (the field is not sent; specs/lms-load-controls.md D2). */
function TriSeg<T>({ label, value, on, off, disabled, onChange }: { label: string; value: T | undefined; on: T; off: T; disabled?: boolean; onChange: (v: T | undefined) => void }) {
  const opts: Array<[string, T | undefined]> = [['Default', undefined], ['On', on], ['Off', off]]
  return (
    <span className="ps-seg" role="group" aria-label={label}>
      {opts.map(([text, v]) => <button key={text} type="button" aria-pressed={value === v} disabled={disabled} onClick={() => onChange(v)}>{text}</button>)}
    </span>
  )
}

function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: () => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="ps-sw" disabled={disabled} onClick={onChange} />
}

function KeyInput({ value, onChange, label, placeholder }: { value: string; onChange: (v: string) => void; label: string; placeholder: string }) {
  const [show, setShow] = useState(false)
  return (
    <div className="ps-fieldwrap">
      <input
        aria-label={label} type={show ? 'text' : 'password'} className="ps-field" style={{ paddingRight: 36 }} value={value}
        placeholder={placeholder} spellCheck={false} autoComplete="off" onChange={(e) => onChange(e.target.value)}
      />
      <button type="button" className="ps-icon" aria-label={show ? 'Hide key' : 'Show key'} onClick={() => setShow((v) => !v)}>
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  )
}

/** Dropdown when a model list is available, text input otherwise (the control each provider renders today). */
function ModelControl({ label, value, models, onChange, placeholder, disabled }: {
  label: string; value: string; models: string[]; onChange: (v: string) => void; placeholder: string; disabled?: boolean
}) {
  if (models.length === 0) {
    return <input aria-label={label} className="ps-field" value={value} placeholder={placeholder} disabled={disabled} spellCheck={false} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
  }
  return (
    <div className="ps-fieldwrap">
      <select aria-label={label} className="ps-field" value={value} onChange={(e) => onChange(e.target.value)}>
        {value && !models.includes(value) && <option value={value}>{value}</option>}
        {models.map((m) => <option key={m} value={m}>{m}</option>)}
      </select>
      <ChevronDown size={16} className="ps-icon" />
    </div>
  )
}

function Refresh({ busy, onClick, disabled }: { busy: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="ps-refresh" onClick={onClick} disabled={busy || disabled}>
      <RefreshCw size={11} className={busy ? 'animate-spin' : ''} />{busy ? 'Fetching…' : 'Refresh'}
    </button>
  )
}

function MessageCard({ children, tone = 'warn' }: { children: ReactNode; tone?: 'warn' | 'busy' }) {
  return (
    <div className="ps-card ps-msgcard">
      {tone === 'warn'
        ? <AlertTriangle size={18} style={{ color: '#ffd54f', flex: 'none' }} />
        : <span className="w-3 h-3 rounded-full border-2 border-neutral-600 border-t-accent-500 animate-spin" style={{ flex: 'none' }} />}
      <span>{children}</span>
    </div>
  )
}

/** The sampling fields the next request carries, from samplingPayload (never a key). */
export function previewRows(p: BackendProvider, form: Form, thinking: boolean): Array<{ key: string; value: string; omitted: boolean }> {
  const sup = SAMPLING_SUPPORT[p]
  const sp = samplingPayload(p, form as SamplingSettings, { thinking })
  const flat = (p === 'ollama' ? sp.options : sp)!
  const max = p === 'ollama' ? sp.options?.num_predict : sp.max_tokens
  const rows = [
    { key: sup.temperature, value: flat.temperature!.toFixed(2), omitted: false },
    { key: sup.topP, value: flat.top_p!.toFixed(2), omitted: false },
  ]
  if (sup.repeatPenalty) rows.push({ key: sup.repeatPenalty, value: sp.repeat_penalty!.toFixed(2), omitted: false })
  rows.push(max === undefined ? { key: sup.maxTokens, value: 'omitted · unlimited', omitted: true } : { key: sup.maxTokens, value: String(max), omitted: false })
  if (sup.reasoningEffort) {
    const effort = form.openrouterReasoningEffort ?? 'auto'
    rows.push(sp.reasoning
      ? { key: sup.reasoningEffort, value: sp.reasoning.effort, omitted: false }
      : { key: sup.reasoningEffort, value: effort === 'auto' ? 'omitted · auto' : 'omitted · thinking off', omitted: true })
  }
  return rows
}

interface ProviderSettingsPanelProps {
  /** Tells SettingsPage an LM Studio reload is running, so the close button waits for it. */
  onReloadingChange?: (reloading: boolean) => void
}

export function ProviderSettingsPanel({ onReloadingChange }: ProviderSettingsPanelProps) {
  const { selectedModel, setSelectedModel, thinkingMode } = useModelStore()
  const [active, setActive] = useState<BackendProvider>('lmstudio')
  const [saved, setSaved] = useState<Form | null>(null)
  const [form, setForm] = useState<Form | null>(null)
  const [busy, setBusy] = useState<null | 'saving' | 'reloading'>(null)
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null)

  const [lmsModels, setLmsModels] = useState<AvailableModel[]>([])
  const [ollamaModels, setOllamaModels] = useState<string[]>([])
  const [ollamaLoading, setOllamaLoading] = useState(false)
  const [ollamaError, setOllamaError] = useState<string | null>(null)
  const [mtplxModels, setMtplxModels] = useState<string[]>([])
  const [mtplxLoading, setMtplxLoading] = useState(false)
  const [mtplxError, setMtplxError] = useState<string | null>(null)
  const [mtplxEmpty, setMtplxEmpty] = useState(false)
  const [orModels, setOrModels] = useState<string[]>([])
  const [orModalities, setOrModalities] = useState<Record<string, string[]>>({})
  const [orPricing, setOrPricing] = useState<Record<string, { prompt: number | null; completion: number | null; cacheRead: number | null }>>({})
  const [orLoading, setOrLoading] = useState(false)
  const [orError, setOrError] = useState<string | null>(null)
  const [orCredits, setOrCredits] = useState<string | null>(null)

  const lms = useProviderDaemon(active, 'lmstudio')
  const lmsLoad = useLmsLoadState()
  /** Saved LM Studio load settings per model key; the form holds the selected model's (lms* fields). */
  const [lmsMap, setLmsMap] = useState<LmsLoadSettingsMap>({})
  const [lmsInfo, setLmsInfo] = useState<{ model: string; format: LmsModelFormat | null; tableBytes: number | null; mtpHead?: boolean } | null>(null)
  const mtplx = useProviderDaemon(active, 'mtplx')

  // ── Load ────────────────────────────────────────────────────────────────
  useEffect(() => {
    Promise.all([window.api.getBackendSettings(), window.api.getModelConfig(), window.api.getAvailableModels()])
      .then(([b, cfg, models]) => {
        const { provider, ...backendRest } = b
        const loaded: Form = {
          ...backendRest,
          backendProvider: provider,
          modelId: cfg.modelId,
          contextLength: clampCtx(cfg.contextLength),
          gpuOffload: cfg.gpuOffload ?? false,
          temperature: cfg.temperature ?? 0.7,
          topP: cfg.topP ?? 0.95,
          maxOutputTokens: cfg.maxOutputTokens ?? 16384,
          repeatPenalty: cfg.repeatPenalty ?? 1.1,
          systemPrompt: cfg.systemPrompt ?? '',
          unlimitedOutputTokens: cfg.unlimitedOutputTokens ?? false,
          openrouterReasoningEffort: b.openrouterReasoningEffort ?? 'auto',
          ...lmsFormFields(cfg.lmsLoadSettings?.[cfg.modelId]),
        }
        setLmsMap(cfg.lmsLoadSettings ?? {})
        setActive(provider)
        setSaved(loaded)
        setForm(loaded)
        setLmsModels(provider === 'lmstudio' ? models : [])
      })
      .catch((e) => setResult({ ok: false, msg: `Could not load settings: ${(e as Error).message}` }))
  }, [])

  const set = useCallback((patch: Record<string, unknown>) => {
    setForm((f) => (f ? { ...f, ...patch } : f))
    setResult(null)
  }, [])

  // ── Model lists ─────────────────────────────────────────────────────────
  // LM Studio lists installed models once its daemon is running.
  useEffect(() => {
    if (!lms.ready) return
    window.api.getAvailableModels().then(setLmsModels).catch(() => { /* keep the list we have */ })
  }, [lms.ready])

  // The selected LM Studio model's format and file-based recommendation (read in the main process, cached there).
  const lmsModelId = form?.backendProvider === 'lmstudio' ? form.modelId : null
  useEffect(() => {
    if (!lmsModelId || !lms.ready || !window.api.getLmsModelInfo) return
    let live = true
    window.api.getLmsModelInfo(lmsModelId).then((i) => { if (live) setLmsInfo({ model: lmsModelId, ...i }) }).catch(() => { /* no recommendation */ })
    return () => { live = false }
  }, [lmsModelId, lms.ready])

  const fetchOllama = useCallback(async (url: string, key: string, current: string) => {
    setOllamaLoading(true)
    setOllamaError(null)
    try {
      const r = await window.api.getOllamaModels(url, key)
      if (r.error) { setOllamaError(r.error); setOllamaModels([]) } else {
        setOllamaModels(r.models)
        if (!current && r.models.length > 0) set({ ollamaModel: r.models[0] })
      }
    } catch (e) { setOllamaError((e as Error).message); setOllamaModels([]) } finally { setOllamaLoading(false) }
  }, [set])

  const fetchMtplx = useCallback(async (url: string, current: string) => {
    setMtplxLoading(true)
    setMtplxError(null)
    try {
      const r = await window.api.getMtplxModels(url)
      if (r.error) { setMtplxError(r.error); setMtplxModels([]); setMtplxEmpty(false) } else {
        setMtplxModels(r.models)
        // Only a successful, empty list means "nothing installed"; a failed fetch is unverified.
        setMtplxEmpty(r.models.length === 0)
        if (!current && r.models.length > 0) set({ mtplxModel: r.models[0] })
      }
    } catch (e) { setMtplxError((e as Error).message); setMtplxModels([]); setMtplxEmpty(false) } finally { setMtplxLoading(false) }
  }, [set])

  const fetchOpenRouter = useCallback(async (key: string, current: string) => {
    if (!key) return
    setOrLoading(true)
    setOrError(null)
    try {
      const r = await window.api.getOpenRouterModels(key)
      if (r.error) { setOrError(r.error); setOrModels([]); setOrModalities({}); setOrPricing({}) } else {
        setOrModels(r.models)
        setOrModalities(r.modalities ?? {})
        setOrPricing(r.pricing ?? {})
        if (!current && r.models.length > 0) set({ openrouterModel: r.models[0] })
      }
    } catch (e) { setOrError((e as Error).message); setOrModels([]) } finally { setOrLoading(false) }
  }, [set])

  const sel = form?.backendProvider
  const loaded = !!form
  // Fetch when the provider is selected (and again 800 ms after its URL or key changes).
  useEffect(() => {
    if (!form || sel !== 'ollama') return
    const t = setTimeout(() => fetchOllama(form.ollamaBaseUrl, form.ollamaApiKey, form.ollamaModel), ollamaModels.length || ollamaError ? 800 : 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, loaded, form?.ollamaBaseUrl, form?.ollamaApiKey])

  useEffect(() => {
    if (!form || !mtplx.ready) return
    const t = setTimeout(() => fetchMtplx(form.mtplxBaseUrl, form.mtplxModel), mtplxModels.length ? 800 : 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mtplx.ready, loaded, form?.mtplxBaseUrl])

  useEffect(() => {
    if (!form || sel !== 'openrouter') return
    const t = setTimeout(() => fetchOpenRouter(form.openrouterApiKey, form.openrouterModel), orModels.length ? 800 : 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, loaded, form?.openrouterApiKey])

  // OpenRouter credits, for the running OpenRouter only.
  useEffect(() => {
    const key = saved?.openrouterApiKey
    if (active !== 'openrouter' || !key) return
    window.api.getOpenRouterStats(key)
      .then((r) => setOrCredits(!r.error && r.credits ? (r.credits.total_credits - r.credits.total_usage).toFixed(2) : null))
      .catch(() => setOrCredits(null))
  }, [active, saved?.openrouterApiKey])

  // ── Derived ─────────────────────────────────────────────────────────────
  const pending = !!form && form.backendProvider !== active
  const dirty = useMemo(() => !!form && !!saved && (Object.keys(FIELD_CLASS) as ProviderField[]).some((f) => form[f] !== saved[f]), [form, saved])
  const restart = !!form && !!saved && requiresRestart(saved, form)
  // Unsaved load settings (mockup tab 2): Discard / Save and reload. Context, model and GPU offload keep Save settings.
  const loadDirty = !!form && !!saved && !restart && form.backendProvider === 'lmstudio' && savePlan(saved, form).reloads
    && (Object.keys(LMS_FORM_KEYS) as ProviderField[]).some((f) => FIELD_CLASS[f] === 'reload' && form[f] !== saved[f])
  // Restarting into a verified-empty MTPLX leaves nothing to answer; other saves (a prompt, sampling) are not blocked.
  const blockedEmptyMtplx = sel === 'mtplx' && mtplxEmpty && restart
  const runningModel = selectedModel || (saved ? (active === 'lmstudio' ? saved.modelId : saved[SLUG[active] ?? '']) : '') || '—'

  // ── Save / Discard ──────────────────────────────────────────────────────
  const save = useCallback(async () => {
    if (!form || !saved || busy) return
    const plan = savePlan(saved, form)
    setBusy(plan.reloads ? 'reloading' : 'saving')
    if (plan.reloads) onReloadingChange?.(true)
    setResult(null)
    try {
      const r = await runProviderSave(saved, form, window.api)
      if (r.plan.restart) return // the app is restarting
      const loadFailed = r.reload !== undefined && !r.reload.success
      // Load settings were saved for form.modelId before the reload (whatever its outcome).
      const map = Object.keys(LMS_FORM_KEYS).some((f) => saved[f] !== form[f]) ? { ...lmsMap, [form.modelId]: lmsSettingsFromForm(form) } : lmsMap
      setLmsMap(map)
      const next: Form = loadFailed
        ? { ...form, modelId: saved.modelId, contextLength: saved.contextLength, gpuOffload: saved.gpuOffload, ...lmsFormFields(map[saved.modelId]) }
        : { ...form, ...(r.reloaded && r.reload?.confirmedCtx ? { contextLength: r.reload.confirmedCtx } : {}) }
      setSaved(next)
      setForm(next)
      // The request model is the renderer's selected model: follow a saved change for the running provider.
      if (active === 'lmstudio' && 'modelId' in r.plan.load && r.reloaded) setSelectedModel(form.modelId)
      const slug = SLUG[active]
      if (slug && slug in r.plan.backend) setSelectedModel(form[slug])
      if (loadFailed) setResult({ ok: false, msg: r.reload!.error ?? 'Reload failed. Check LM Studio.' })
      else if (r.reloaded) {
        const actual = next.contextLength
        setResult({ ok: true, msg: actual !== form.contextLength
          ? `Model reloaded. LM Studio reports ${fmtCtx(actual)} context (requested ${fmtCtx(form.contextLength)}).`
          : `Model reloaded with ${fmtCtx(actual)} context.` })
      } else setResult({ ok: true, msg: 'Settings saved.' })
    } catch (e) {
      setResult({ ok: false, msg: (e as Error).message })
    } finally {
      setBusy(null)
      if (plan.reloads) onReloadingChange?.(false)
    }
  }, [form, saved, busy, active, onReloadingChange, setSelectedModel, lmsMap])

  const discard = () => { setForm(saved); setResult(null) }

  if (!form || !saved) {
    return <div className="ps"><div className="ps-inner"><p className="ps-hint">{result?.msg ?? 'Loading…'}</p></div></div>
  }

  const p = form.backendProvider
  const locked = pending
  const sup = SAMPLING_SUPPORT[p]
  const thinking = thinkingMode === 'thinking'

  // ── Sections ────────────────────────────────────────────────────────────
  const daemonPill = (d: typeof lms, labels: { pending: string; ready: string; starting: string; error: string }) => {
    if (pending) return <span className="ps-pill pend">{labels.pending}</span>
    if (d.daemon.phase === 'error') return <span className="ps-pill err">{labels.error}</span>
    if (d.ready) return <span className="ps-pill ok">{labels.ready}</span>
    return <span className="ps-pill">{labels.starting}</span>
  }

  const connection = (() => {
    // A hidden provider (DISABLED_PROVIDERS) can only come from an old settings file: no fields, pick another.
    if (p === 'nvidia') return <MessageCard>{NAME[p]} is no longer available. Choose another provider above.</MessageCard>
    if (p === 'lmstudio') return (
      <div className="ps-card">
        <div className="ps-row"><h2>LM Studio daemon</h2>{daemonPill(lms, { pending: 'Stopped · starts on restart', ready: 'Running', starting: 'Starting', error: 'Error' })}</div>
        <p className="ps-hint">The app starts and stops the LM Studio daemon for you. Models are listed once it is running.</p>
      </div>
    )
    if (p === 'ollama') {
      const mode = form.ollamaBaseUrl === OLLAMA_LOCAL ? 'local' : form.ollamaBaseUrl === OLLAMA_CLOUD ? 'cloud' : null
      return (
        <div className="ps-card">
          <div className="ps-row">
            <h2>Base URL</h2>
            <div className="ps-seg">
              <button type="button" aria-pressed={mode === 'local'} onClick={() => set({ ollamaBaseUrl: OLLAMA_LOCAL })}>Local</button>
              <button type="button" aria-pressed={mode === 'cloud'} onClick={() => set({ ollamaBaseUrl: OLLAMA_CLOUD })}>Cloud</button>
            </div>
          </div>
          <p className="ps-hint">Use <span className="ps-mono">{OLLAMA_CLOUD}</span> for Ollama Cloud, or <span className="ps-mono">{OLLAMA_LOCAL}</span> for a local instance. The toggle fills either value, still editable.</p>
          <input aria-label="Base URL" className="ps-field" value={form.ollamaBaseUrl} placeholder={OLLAMA_CLOUD} spellCheck={false} autoComplete="off" onChange={(e) => set({ ollamaBaseUrl: e.target.value })} />
          <div className="ps-row" style={{ marginTop: 4 }}><h2>API key</h2><span className="ps-hint">Required for Ollama Cloud, not for a local instance.</span></div>
          <KeyInput label="API key" value={form.ollamaApiKey} placeholder="ollama_…" onChange={(v) => set({ ollamaApiKey: v })} />
        </div>
      )
    }
    if (p === 'mtplx') return (
      <div className="ps-card">
        <div className="ps-row"><h2>Base URL</h2>{daemonPill(mtplx, { pending: 'Server stopped · starts on restart', ready: 'Server ready', starting: 'Server starting', error: 'Server error' })}</div>
        <p className="ps-hint">Where the MTPLX server is listening. Defaults to <span className="ps-mono">http://localhost:8000</span>. Change the port here if you configured MTPLX to use a different one. Changing it restarts the app.</p>
        <input aria-label="Base URL" className="ps-field" value={form.mtplxBaseUrl} placeholder="http://localhost:8000" spellCheck={false} autoComplete="off" onChange={(e) => set({ mtplxBaseUrl: e.target.value })} />
      </div>
    )
    return (
      <div className="ps-card">
        <div className="ps-row">
          <h2>OpenRouter API key</h2>
          <div className="ps-row" style={{ gap: 10 }}>
            {!pending && orCredits !== null && <span className="ps-mono" style={{ fontSize: 12, color: '#8b8b8b' }}>Credits remaining <span style={{ color: '#fff' }}>${orCredits}</span></span>}
            {pending ? <span className="ps-pill pend">Not connected</span> : orCredits !== null && <span className="ps-pill ok">Connected</span>}
          </div>
        </div>
        <KeyInput label="OpenRouter API key" value={form.openrouterApiKey} placeholder="sk-or-…" onChange={(v) => set({ openrouterApiKey: v })} />
        <p className="ps-hint">Starts with <span className="ps-mono">sk-or-</span>. Get one at <button type="button" className="ps-link" onClick={() => window.api.openExternal('https://openrouter.ai/keys')}>openrouter.ai/keys</button>. Free models: 20 requests per minute, 50 per day.</p>
      </div>
    )
  })()

  const daemonGate = (d: typeof lms, name: string): ReactNode => {
    if (d.ready) return null
    if (d.daemon.phase === 'error') return (
      <div className="ps-card">
        <span className="ps-err">{d.daemon.error ?? `${name} failed to start.`}</span>
        <button type="button" className="ps-b" style={{ alignSelf: 'flex-start' }} onClick={d.retry}><RefreshCw size={11} />Retry</button>
      </div>
    )
    return <MessageCard tone="busy">{name} is starting up…</MessageCard>
  }

  const modelSection = (() => {
    if (pending) return (
      <section>
        <h2 style={{ marginBottom: 8 }}>Model</h2>
        <MessageCard>{p === 'lmstudio'
          ? 'Restart required to start the LM Studio daemon. Installed models appear here once it is running.'
          : `Restart required to activate ${NAME[p]}. Available models appear here once it is running.`}</MessageCard>
      </section>
    )
    if (p === 'nvidia') return null
    if (p === 'lmstudio') {
      const gate = daemonGate(lms, 'LM Studio')
      const current = lmsModels.find((m) => m.id === form.modelId)
      return (
        <section>
          <div className="ps-sechead"><h2>Active model</h2>{form.modelId === saved.modelId && (() => {
            // The runtime's state for the saved model (spec 5, Status); before it reports, the model list's.
            const phase = lmsLoad.model === saved.modelId && lmsLoad.phase !== 'unknown' ? lmsLoad.phase : current?.state === 'loaded' ? 'loaded' : null
            const label = phase ? PILL_LABEL[phase] : null
            const tone = phase === 'loaded' ? ' ok' : phase === 'failed' ? ' err' : phase === 'loading' || phase === 'warming' ? ' pend' : ''
            return label && <span className={`ps-pill${tone}`}>{label}</span>
          })()}</div>
          {gate ?? (
            <div className="ps-card">
              {lmsModels.length > 0 ? (
                <div className="ps-fieldwrap">
                  <select aria-label="Active model" className="ps-field" value={form.modelId} disabled={!!busy} onChange={(e) => set({ modelId: e.target.value, ...lmsFormFields(lmsMap[e.target.value]) })}>
                    {lmsModels.map((m) => <option key={m.id} value={m.id}>{m.id}{m.state === 'loaded' ? ' (loaded)' : ''}</option>)}
                  </select>
                  <ChevronDown size={16} className="ps-icon" />
                </div>
              ) : <div className="ps-field ps-row" style={{ minHeight: 40 }}><span>{saved.modelId || '—'}</span></div>}
              <div className="ps-row">
                <div><div style={{ fontWeight: 500 }}>GPU offload</div><p className="ps-hint">Offloads all model layers to the GPU. Applies when the model is reloaded.</p></div>
                <Switch label="GPU offload" checked={!!form.gpuOffload} disabled={!!busy} onChange={() => set({ gpuOffload: !form.gpuOffload })} />
              </div>
            </div>
          )}
        </section>
      )
    }
    if (p === 'ollama') return (
      <section>
        <div className="ps-sechead"><h2>Model</h2><Refresh busy={ollamaLoading} onClick={() => fetchOllama(form.ollamaBaseUrl, form.ollamaApiKey, form.ollamaModel)} /></div>
        <div className="ps-card">
          <ModelControl label="Model" value={form.ollamaModel} models={ollamaModels} placeholder={ollamaLoading ? 'Fetching models…' : 'e.g. qwen3:32b'} disabled={ollamaLoading} onChange={(v) => set({ ollamaModel: v })} />
          {ollamaError && <p className="ps-err">Could not fetch models: {ollamaError}</p>}
        </div>
      </section>
    )
    if (p === 'mtplx') {
      const gate = daemonGate(mtplx, 'MTPLX')
      return (
        <section>
          <div className="ps-sechead"><h2>Model</h2>{!gate && <Refresh busy={mtplxLoading} onClick={() => fetchMtplx(form.mtplxBaseUrl, form.mtplxModel)} />}</div>
          {gate ?? (
            <div className="ps-card">
              <ModelControl label="Model" value={form.mtplxModel} models={mtplxModels} placeholder={mtplxLoading ? 'Fetching models…' : 'e.g. Qwen3-30B-A3B-MLX-4bit'} disabled={mtplxLoading} onChange={(v) => set({ mtplxModel: v })} />
              {mtplxError && <p className="ps-err">Could not fetch models: {mtplxError}</p>}
              {mtplxEmpty && <p className="ps-warn">MTPLX has no models installed. Open the MTPLX app and install a model first.</p>}
              <p className="ps-hint">Which model MTPLX actually loads is configured in the MTPLX app itself. The app only names it on the request.</p>
            </div>
          )}
        </section>
      )
    }
    const mods = orModalities[form.openrouterModel] ?? []
    const price = orPricing[form.openrouterModel]
    const fmt = (n: number | null) => (n === null ? null : n === 0 ? 'free' : `$${(n * 1_000_000).toPrecision(4)}`)
    const ICONS: Record<string, ReactNode> = { text: <Type size={11} />, image: <Image size={11} />, audio: <AudioLines size={11} />, video: <Video size={11} />, file: <FileText size={11} /> }
    return (
      <section>
        <div className="ps-sechead"><h2>Model</h2><Refresh busy={orLoading} disabled={!form.openrouterApiKey} onClick={() => fetchOpenRouter(form.openrouterApiKey, form.openrouterModel)} /></div>
        <div className="ps-card">
          <p className="ps-hint">Enter any model slug, for example <span className="ps-mono">anthropic/claude-sonnet-4</span>. Browse <button type="button" className="ps-link" onClick={() => window.api.openExternal('https://openrouter.ai/models')}>openrouter.ai/models</button>.</p>
          <ModelControl label="Model" value={form.openrouterModel} models={orModels} placeholder="anthropic/claude-sonnet-4" onChange={(v) => set({ openrouterModel: v })} />
          {orError && <p className="ps-err">Could not fetch models: {orError}</p>}
          {(mods.length > 0 || price) && (
            <div className="ps-tiles">
              <div><div className="t">Inputs</div><div style={{ marginTop: 4, display: 'flex' }}>{mods.filter((m) => ICONS[m]).map((m) => <span key={m} title={m} className={m === 'text' ? 'ps-ic' : 'ps-ic r'}>{ICONS[m]}</span>)}</div></div>
              {(['in', 'out', 'cached'] as const).map((tag) => {
                const v = price ? fmt(tag === 'in' ? price.prompt : tag === 'out' ? price.completion : price.cacheRead) : null
                return <div key={tag}><div className="t">{tag}</div><div className="v ps-mono">{v ?? 'n/a'}{v && v !== 'free' && <i> / M tok</i>}</div></div>
              })}
            </div>
          )}
        </div>
      </section>
    )
  })()

  // ── Memory and loading (LM Studio; specs/lms-load-controls.md 5, mockup tabs 1 to 3) ──
  const memorySection = (() => {
    if (p !== 'lmstudio' || pending || !lms.ready || !form.modelId) return null
    const info = lmsInfo?.model === form.modelId ? lmsInfo : null
    const mlx = info?.format === 'mlx'
    const off = !!busy
    const applied = form.lmsKeepInMemory === false && form.lmsMmap !== false
    // specs/lms-mtp.md 5: a suggestion to try, from the file's header only; it never claims a speedup.
    const mtpTried = form.lmsSpeculativeMtp === true && (form.lmsDraftMaxTokens ?? DEFAULT_DRAFT_TOKENS) === DEFAULT_DRAFT_TOKENS
    const ttlKnown = TTL_CHOICES.some((c) => c.seconds === form.lmsTtlSeconds)
    const row = (title: string, hint: string, control: ReactNode) => (
      <div className="ps-row ps-mrow"><div><div className="ps-t">{title}</div><p className="ps-hint">{hint}</p></div>{control}</div>
    )
    return (
      <section aria-label="Memory and loading">
        <div className="ps-sechead"><h2>Memory and loading</h2>{info?.format && <span className="ps-mono ps-hint">{info.format.toUpperCase()}</span>}</div>
        <div className="ps-card">
          {!mlx && info?.tableBytes && !applied && (
            <div className="ps-rec ps-row">
              <div><div className="ps-t">Recommended for this model</div><p className="ps-hint">Its file has a {fmtGiB(info.tableBytes)} lookup table that can stay on disk. Turn Keep model in memory off and leave Memory map on.</p></div>
              <button type="button" className="ps-b" aria-label="Apply recommended" disabled={off} onClick={() => set({ lmsKeepInMemory: false, lmsMmap: true })}>Apply</button>
            </div>
          )}
          {!mlx && info?.mtpHead && !mtpTried && (
            <div className="ps-rec ps-row">
              <div><div className="ps-t">Draft head</div><p className="ps-hint">This file includes a draft head. Try Speculative decoding (MTP) with 1 draft token and compare.</p></div>
              <button type="button" className="ps-b" aria-label="Apply draft head suggestion" disabled={off} onClick={() => set({ lmsSpeculativeMtp: true, lmsDraftMaxTokens: DEFAULT_DRAFT_TOKENS })}>Apply</button>
            </div>
          )}
          {!mlx && row('Keep model in memory', 'Locks the model into RAM. Turn off for models with an on-disk table, such as one with an n-gram table. On can pull the whole file into RAM.',
            <TriSeg label="Keep model in memory" value={form.lmsKeepInMemory} on={true} off={false} disabled={off} onChange={(v) => set({ lmsKeepInMemory: v })} />)}
          {!mlx && row('Memory map', 'Reads the model file from disk as needed. Leave on for on-disk tables.',
            <TriSeg label="Memory map" value={form.lmsMmap} on={true} off={false} disabled={off} onChange={(v) => set({ lmsMmap: v })} />)}
          {!mlx && row('On-disk tables', 'On reads eligible lookup tables from disk. Off keeps them in RAM.',
            <TriSeg label="On-disk tables" value={form.lmsLazyMode} on="on" off="off" disabled={off} onChange={(v) => set({ lmsLazyMode: v })} />)}
          {!mlx && row('K cache type', `Precision the attention keys are kept in. At a long context the cache is the largest thing after the weights. 8-bit stores the same window in ${Math.round(100 * cacheTypeRatio('q8_0'))}% of the room, 4-bit in ${Math.round(100 * cacheTypeRatio('q4_0'))}%.`,
            <select aria-label="K cache type" className="ps-field ps-sel" disabled={off} value={form.lmsCacheTypeK ?? ''}
              onChange={(e) => set({ lmsCacheTypeK: e.target.value === '' ? undefined : e.target.value })}>
              {CACHE_TYPE_CHOICES.map((c) => <option key={c.type} value={c.type === 'f16' ? '' : c.type}>{c.label}</option>)}
              {form.lmsCacheTypeK && !CACHE_TYPE_CHOICES.some((c) => c.type === form.lmsCacheTypeK) && <option value={form.lmsCacheTypeK}>{form.lmsCacheTypeK} (saved)</option>}
            </select>)}
          {!mlx && row('V cache type', 'The same for the attention values. Only takes effect with Flash Attention on.',
            <select aria-label="V cache type" className="ps-field ps-sel" disabled={off} value={form.lmsCacheTypeV ?? ''}
              onChange={(e) => set({ lmsCacheTypeV: e.target.value === '' ? undefined : e.target.value })}>
              {CACHE_TYPE_CHOICES.map((c) => <option key={c.type} value={c.type === 'f16' ? '' : c.type}>{c.label}</option>)}
              {form.lmsCacheTypeV && !CACHE_TYPE_CHOICES.some((c) => c.type === form.lmsCacheTypeV) && <option value={form.lmsCacheTypeV}>{form.lmsCacheTypeV} (saved)</option>}
            </select>)}
          {!mlx && row('Flash Attention', 'Required for a V cache type below Default. Leave on Default unless a load fails with it on.',
            <TriSeg label="Flash Attention" value={form.lmsFlashAttention} on={true} off={false} disabled={off} onChange={(v) => set({ lmsFlashAttention: v })} />)}
          {!mlx && row('Speculative decoding (MTP)', 'Uses the model\'s own draft head to generate several tokens per step. Faster when the guesses are right. Needs a model that includes the head. Applies when the model is reloaded.',
            <TriSeg label="Speculative decoding (MTP)" value={form.lmsSpeculativeMtp} on={true} off={false} disabled={off} onChange={(v) => set({ lmsSpeculativeMtp: v })} />)}
          {!mlx && form.lmsSpeculativeMtp === true && row('Draft tokens', 'More draft tokens ran slower in testing. 1 was measured on Qwen 4 35B only.',
            <select aria-label="Draft tokens" className="ps-field ps-sel" disabled={off} value={String(form.lmsDraftMaxTokens ?? DEFAULT_DRAFT_TOKENS)}
              onChange={(e) => set({ lmsDraftMaxTokens: Number(e.target.value) })}>
              {DRAFT_TOKEN_CHOICES.map((n) => <option key={n} value={String(n)}>{n}</option>)}
            </select>)}
          {row('Unload when idle', 'The model is loaded again the next time you need it.',
            <select aria-label="Unload when idle" className="ps-field ps-sel" disabled={off} value={form.lmsTtlSeconds ?? ''}
              onChange={(e) => set({ lmsTtlSeconds: e.target.value === '' ? undefined : Number(e.target.value) })}>
              {TTL_CHOICES.map((c) => <option key={c.label} value={c.seconds ?? ''}>{c.label}</option>)}
              {!ttlKnown && <option value={form.lmsTtlSeconds}>After {Math.round(form.lmsTtlSeconds / 60)} minutes</option>}
            </select>)}
          {row('Warm up after loading', 'Reads the system prompt and tools in advance, so your first message starts sooner.',
            <Switch label="Warm up after loading" checked={form.lmsWarmUp !== false} disabled={off} onChange={() => set({ lmsWarmUp: form.lmsWarmUp === false ? undefined : false })} />)}
          {mlx && <p className="ps-hint">Keep model in memory, Memory map, On-disk tables, the cache types and speculative decoding apply to GGUF models only. Where an MLX build keeps its n-gram table depends on how the build was made.</p>}
          <p className="ps-hint">Saved for this model only. “Default” leaves LM Studio’s own setting in place.</p>
        </div>
      </section>
    )
  })()

  const ctxPct = ((Math.log2(form.contextLength) - 12) / 7) * 100
  const contextCard = (
    <section className="ps-card">
      <div className="ps-row"><h2>Context length</h2><span className="ps-mono" style={{ fontSize: 11, color: '#8b8b8b' }}>≈ {fmtCtx(form.contextLength)} context</span></div>
      <div className="ps-row" style={{ justifyContent: 'flex-start' }}>
        <input
          aria-label="Context length" type="number" className="ps-field" style={{ width: 140, textAlign: 'center' }}
          min={MIN_CTX} max={MAX_CTX} step={1024} value={form.contextLength} disabled={locked || !!busy}
          onChange={(e) => set({ contextLength: clampCtx(Number(e.target.value) || MIN_CTX) })}
        />
        <span className="ps-hint">tokens</span>
      </div>
      <input
        aria-label="Context length slider" type="range" className="ui-range" min={12} max={19} step={0.01}
        value={Math.log2(form.contextLength)} disabled={locked || !!busy} style={{ ['--p' as string]: `${ctxPct}%` } as CSSProperties}
        onChange={(e) => set({ contextLength: clampCtx(Math.round(2 ** Number(e.target.value) / 1024) * 1024) })}
      />
      <div className="ps-chips">
        {PRESETS.map((n) => (
          <button key={n} type="button" className="ps-chip" aria-pressed={form.contextLength === n} disabled={locked || !!busy} onClick={() => set({ contextLength: n })}>{fmtCtx(n)}</button>
        ))}
      </div>
      <p className="ps-hint">{p === 'lmstudio' ? 'Changing it reloads the model.' : 'Used to budget how much history is sent.'}</p>
    </section>
  )

  const param = (label: string, value: number, min: number, max: number, step: number, key: string, off?: string) => (
    <div className="ps-param" data-param={key} data-off={off ? 'true' : undefined}>
      <div className="ps-row"><span>{label}</span><span className="ps-mono">{value.toFixed(2)}</span></div>
      <DebouncedSlider label={label} value={value} min={min} max={max} step={step} disabled={locked || !!busy} onChange={(v) => set({ [key]: v })} />
      <div className="ps-ends">{off ? <span className="why">{off}</span> : <span>{min === 1 ? '1.0' : min}</span>}<span>{max}</span></div>
    </div>
  )

  const samplingCard = (
    <section className="ps-card">
      <h2>Sampling</h2>
      {param('Temperature', form.temperature, 0, 2, 0.05, 'temperature')}
      {param('Top P', form.topP, 0, 1, 0.01, 'topP')}
      {param('Repeat penalty', form.repeatPenalty, 1, 1.5, 0.01, 'repeatPenalty', sup.repeatPenalty ? undefined : `Not sent to ${NAME[p]}`)}
      <div className="ps-param">
        <div className="ps-row">
          <span>Max output tokens</span>
          <span className="ps-row" style={{ gap: 8, fontSize: 12, color: '#8b8b8b' }}>Unlimited
            <Switch label="Unlimited output" checked={!!form.unlimitedOutputTokens} disabled={locked || !!busy} onChange={() => set({ unlimitedOutputTokens: !form.unlimitedOutputTokens })} />
          </span>
        </div>
        <input
          aria-label="Max output tokens" type="number" className="ps-field" style={{ textAlign: 'center', marginTop: 6 }}
          min={512} max={form.contextLength} step={512} value={form.maxOutputTokens} disabled={locked || !!busy || !!form.unlimitedOutputTokens}
          onChange={(e) => set({ maxOutputTokens: Math.max(512, Math.min(form.contextLength, Number(e.target.value) || 512)) })}
        />
        {sup.maxTokensCap && <div className="ps-hint" style={{ marginTop: 4 }}>Capped at {sup.maxTokensCap.toLocaleString('en-US')} for {NAME[p]}.</div>}
      </div>
      {p === 'openrouter' && (
        <div style={{ borderTop: '.5px solid rgba(255,255,255,.08)', paddingTop: 14 }}>
          <div style={{ fontWeight: 500, marginBottom: 2 }}>Reasoning effort</div>
          <p className="ps-hint" style={{ marginBottom: 8 }}>Applies when Thinking is on. Auto omits the parameter, which is safest for most models.</p>
          <div className="ps-seg4" role="radiogroup" aria-label="Reasoning effort">
            {(['auto', 'low', 'medium', 'high'] as OpenRouterReasoningEffort[]).map((lv) => (
              <button key={lv} type="button" role="radio" aria-checked={(form.openrouterReasoningEffort ?? 'auto') === lv} disabled={locked || !!busy} onClick={() => set({ openrouterReasoningEffort: lv })}>
                {lv[0].toUpperCase() + lv.slice(1)}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  )

  const previewCard = (
    <section className="ps-card" aria-label="Request preview" style={{ padding: '14px 16px', gap: 6 }}>
      <h2>Request preview</h2>
      <p className="ps-hint">Sampling fields the next chat request will carry.</p>
      <dl className="ps-prev ps-mono">
        {previewRows(p, form, thinking).map((r) => [
          <dt key={`${r.key}-k`}>{r.key}</dt>,
          <dd key={`${r.key}-v`} className={r.omitted ? 'om' : undefined}>{r.value}</dd>,
        ])}
      </dl>
    </section>
  )

  const footerMsg = result
    ? <div className={`msg ${result.ok ? 'ok' : 'err'}`}>{result.msg}</div>
    : <div className="msg">{pending
        ? `Switching from ${NAME[active]} to ${NAME[p]}. The app restarts to apply it.`
        : blockedEmptyMtplx ? 'MTPLX has no models installed. Open the MTPLX app and install a model first.'
        : restart ? 'This change takes effect after the app restarts.'
        : loadDirty ? 'Unsaved load settings. Saving reloads the model.'
        : FOOTER_MSG[p]}</div>

  return (
    <div className="ps">
      <div className="ps-scroll">
        <div className="ps-inner">
          <div className="ps-head">
            <div><h1>Provider</h1><p className="ps-hint" style={{ marginTop: 2 }}>Where your models run, which model answers, and how it is sampled.</p></div>
            <div className="ps-run"><span className="ps-dot" /><span>Running now</span><span className="ps-mono">{NAME[active]} · {runningModel}</span></div>
          </div>

          {pending && (
            <div className="ps-banner" role="status">
              <AlertTriangle size={18} style={{ flex: 'none', marginTop: 2 }} />
              <div>
                <div style={{ fontWeight: 500 }}>Restart required for the provider change to take effect.</div>
                <small>Model, context and sampling settings are locked until the app restarts on {NAME[p]}.</small>
              </div>
            </div>
          )}

          <div className="ps-cols">
            <div className="ps-stack">
              <section>
                <h2>Inference provider</h2>
                <p className="ps-hint" style={{ marginTop: 2 }}>Local providers run on this computer. Switching provider restarts the app.</p>
                <div className="ps-cards">
                  {SELECTABLE_PROVIDERS.map((id) => {
                    const status = id === active ? (id === 'openrouter' ? 'Connected' : 'Running') : id === p ? 'Restart' : ''
                    return (
                    <button key={id} type="button" className="ps-pc" aria-pressed={id === p} aria-label={[NAME[id], KIND[id], status].filter(Boolean).join(', ')} onClick={() => set({ backendProvider: id })}>
                      <b>{id === 'openrouter' ? <Cloud size={16} /> : <Cpu size={16} />}{NAME[id]}</b>
                      <small className="ps-mono">{KIND[id]}</small>
                      {status && <span className={`ps-pill ${id === active ? 'ok' : 'pend'}`}>{status}</span>}
                    </button>
                    )
                  })}
                </div>
              </section>
              {connection}
              {modelSection}
              {memorySection}
              <section>
                <div className="ps-sechead"><h2>System prompt</h2><span className="ps-mono" style={{ fontSize: 11, color: form.systemPrompt.length >= PROMPT_MAX ? '#ff7571' : '#8b8b8b' }}>{form.systemPrompt.length} / {PROMPT_MAX}</span></div>
                <textarea
                  aria-label="System prompt" className="ps-field" value={form.systemPrompt} maxLength={PROMPT_MAX} disabled={!!busy}
                  placeholder="You are a helpful assistant…" onChange={(e) => set({ systemPrompt: e.target.value.slice(0, PROMPT_MAX) })}
                />
              </section>
              <AgentLimitsCard provider={active} rounds={agentRoundLimit(saved?.agentMaxToolRounds)} budget={agentSpendCap(saved?.agentTurnBudgetUsd)} />
            </div>

            <div className={`ps-stack ps-right${locked ? ' ps-locked' : ''}`} role="group" aria-label="Context and sampling" aria-disabled={locked || undefined}>
              {contextCard}
              {samplingCard}
              {previewCard}
            </div>
          </div>
        </div>
      </div>

      <footer className="ps-foot">
        {footerMsg}
        <div className="ps-btns">
          {restart ? (
            <>
              <button type="button" className="ps-b" disabled={!!busy} onClick={discard}>Discard</button>
              <button type="button" className="ps-b pri" disabled={!!busy || blockedEmptyMtplx} onClick={save}><RotateCcw size={15} />Save &amp; Restart</button>
            </>
          ) : loadDirty ? (
            <>
              <button type="button" className="ps-b" disabled={!!busy} onClick={discard}>Discard</button>
              <button type="button" className="ps-b pri" disabled={!!busy} onClick={save}>{busy === 'reloading' ? 'Reloading model…' : 'Save and reload'}</button>
            </>
          ) : (
            <button type="button" className="ps-b pri" disabled={!dirty || !!busy} onClick={save}>
              {busy === 'reloading' ? 'Reloading model…' : busy ? 'Saving…' : 'Save settings'}
            </button>
          )}
        </div>
      </footer>
    </div>
  )
}

