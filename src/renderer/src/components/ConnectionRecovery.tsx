import { useCallback, useEffect, useState } from 'react'
import { Search, Play, Check } from 'lucide-react'
import { SELECTABLE_PROVIDERS, type BackendProvider, type DaemonState, type MtplxInstalledModel } from '../../../shared/types'

/**
 * Ways out of the offline screen. It used to be a dead end: a full-screen overlay with one Retry button, no hint which
 * address was being polled beyond a bare host, and no way to reach Settings or another backend while a local server was
 * down. Everything here works from the overlay itself:
 *
 *   - MTPLX: edit the address, look for a server on another port, start it, point at the mtplx command.
 *   - Any local backend: switch to another backend, or carry on into the app without a model.
 */

const LABELS: Record<BackendProvider, string> = {
  lmstudio: 'LM Studio', ollama: 'Ollama', openrouter: 'OpenRouter', mtplx: 'MTPLX', nvidia: 'NVIDIA Build',
}

type FoundServer = { port: number; baseUrl: string; models: string[]; command: string; likelyMtplx: boolean; unsafePort: boolean }

const field =
  'flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-surface-DEFAULT border border-surface-border text-xs font-mono text-content-secondary ' +
  'placeholder:text-content-muted focus:outline-none focus:border-accent-700/60'
// One-line actions: an action label never wraps or shrinks; the free text beside it (a field, an address) gives way.
const small =
  'whitespace-nowrap shrink-0 px-2.5 py-1.5 rounded-md text-xs border border-surface-border text-content-secondary hover:text-content-primary ' +
  'hover:border-accent-800/60 disabled:opacity-40 disabled:cursor-not-allowed transition-colors'

interface Props {
  provider: BackendProvider
  mtplxBaseUrl: string
  /** The local server's daemon state, owned by ConnectionStatus (which also shows its error and output). */
  daemon?: DaemonState | null
  onRetry: () => void
  /** Leave the overlay and use the app without a model (Settings stays reachable). */
  onContinue?: () => void
  /** A server was chosen and it has a model: let the app show it. */
  onAdoptModel?: (model: string) => void
}

export function ConnectionRecovery({ provider, mtplxBaseUrl, daemon = null, onRetry, onContinue, onAdoptModel }: Props) {
  const [other, setOther] = useState<BackendProvider | ''>('')
  const [switching, setSwitching] = useState(false)
  const options = SELECTABLE_PROVIDERS.filter((p) => p !== provider)

  const switchBackend = async (): Promise<void> => {
    if (!other) return
    setSwitching(true)
    try {
      await window.api.saveBackendSettings({ provider: other })
      await window.api.restartApp()
    } catch {
      setSwitching(false)
    }
  }

  return (
    <div className="w-full flex flex-col gap-4 text-left">
      {provider === 'mtplx' && <MtplxRecovery baseUrl={mtplxBaseUrl} daemon={daemon} onRetry={onRetry} onAdoptModel={onAdoptModel} />}

      <div className="flex flex-col gap-2 pt-4 border-t border-surface-border/60">
        <p className="text-xs text-content-tertiary">Use something else</p>
        <div className="flex items-center gap-2">
          <select
            aria-label="Switch backend"
            value={other}
            onChange={(e) => setOther(e.target.value as BackendProvider | '')}
            className={field}
          >
            <option value="">Choose a backend…</option>
            {options.map((p) => <option key={p} value={p}>{LABELS[p]}</option>)}
          </select>
          <button className={small} disabled={!other || switching} onClick={() => void switchBackend()}>
            {switching ? 'Restarting…' : 'Switch and restart'}
          </button>
        </div>
        {onContinue && (
          <button
            className="self-start text-xs text-content-tertiary hover:text-content-secondary underline underline-offset-2"
            onClick={onContinue}
          >
            Continue without a model
          </button>
        )}
      </div>
    </div>
  )
}

function MtplxRecovery({ baseUrl, daemon, onRetry, onAdoptModel }: { baseUrl: string; daemon: DaemonState | null; onRetry: () => void; onAdoptModel?: (m: string) => void }) {
  const [url, setUrl] = useState(baseUrl)
  const [found, setFound] = useState<FoundServer[] | null>(null)
  const [finding, setFinding] = useState(false)
  const [binPath, setBinPath] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => setUrl(baseUrl), [baseUrl])

  const find = useCallback(async (): Promise<void> => {
    setFinding(true)
    try {
      setFound((await window.api.findMtplxServers()) ?? [])
    } catch {
      setFound([])
    } finally {
      setFinding(false)
    }
  }, [])
  useEffect(() => { void find() }, [find])

  // Model packs on disk: the way out when MTPLX's default model is not downloaded.
  const [installed, setInstalled] = useState<{ models: MtplxInstalledModel[]; selected: string | null; error: string | null } | null>(null)
  const [pick, setPick] = useState('')
  useEffect(() => {
    void Promise.resolve(window.api.listMtplxModels?.())
      .then((r) => r && setInstalled(r))
      .catch(() => setInstalled({ models: [], selected: null, error: 'Could not list the downloaded models.' }))
  }, [])
  const packs = installed?.models ?? []
  const has = (id: string | null | undefined): id is string => !!id && packs.some((m) => m.repoId === id)
  // Saved choice, else the model it just tried (when that one is on disk), else the first downloaded one.
  const chosen = pick || (has(installed?.selected) ? installed!.selected! : has(daemon?.model) ? daemon!.model! : packs[0]?.repoId ?? '')
  const triedMissing = !!daemon?.model && installed !== null && !has(daemon.model) && /not available locally|not cached/i.test(daemon.error ?? '')

  /** Start `mtplx serve --model <chosen>`, then point chat at whatever the new server serves. */
  const loadModel = async (): Promise<void> => {
    setBusy(true)
    try {
      // The old chat id belongs to the old model; cleared, the app adopts the new server's id here or at next launch.
      await window.api.saveBackendSettings({ mtplxServeModel: chosen, mtplxModel: '' })
      // Resolves once the server answers (or fails) — a 27B model can take a minute.
      const s = await window.api.retryMtplxDaemon?.().catch(() => undefined)
      if (s?.phase === 'ready') {
        const served = (await window.api.getMtplxModels(url.trim() || baseUrl).catch(() => null))?.models?.[0]
        if (served) {
          await window.api.saveBackendSettings({ mtplxModel: served })
          onAdoptModel?.(served)
        }
      }
      onRetry()
    } finally {
      setBusy(false)
    }
  }

  const apply = async (patch: { mtplxBaseUrl?: string; mtplxModel?: string; mtplxBinaryPath?: string }): Promise<void> => {
    setBusy(true)
    try {
      await window.api.saveBackendSettings(patch)
      // The poller re-reads the address on every poll; the daemon reads the port when it starts, so restart it.
      await window.api.retryMtplxDaemon?.().catch(() => undefined)
      onRetry()
    } finally {
      setBusy(false)
    }
  }

  const use = async (s: FoundServer): Promise<void> => {
    const model = s.models[0]
    await apply({ mtplxBaseUrl: s.baseUrl, ...(model ? { mtplxModel: model } : {}) })
    if (model) onAdoptModel?.(model)
  }

  const notFound = !!daemon?.error && daemon.error.includes('mtplx command was not found')
  const usable = (found ?? []).filter((s) => !s.unsafePort)
  const blocked = (found ?? []).filter((s) => s.unsafePort)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <p className="text-xs text-content-tertiary">Model to load</p>
        {packs.length > 0 ? (
          <div className="flex items-center gap-2">
            <select aria-label="MTPLX model to load" value={chosen} onChange={(e) => setPick(e.target.value)} className={field}>
              {packs.map((m) => (
                <option key={m.repoId} value={m.repoId}>
                  {m.repoId.split('/').pop()}{m.sizeGb ? ` · ${Math.round(m.sizeGb)} GB` : ''}
                </option>
              ))}
            </select>
            <button className={`${small} flex items-center gap-1.5`} disabled={busy || !chosen} onClick={() => void loadModel()}>
              <Play className="w-3 h-3" />
              {busy ? 'Starting…' : 'Load and start'}
            </button>
          </div>
        ) : installed !== null && (
          <p className="text-xs text-content-muted leading-relaxed">
            {installed.error ?? 'No MTPLX models are downloaded yet.'} Download one in the MTPLX app, or run{' '}
            <span className="font-mono text-content-secondary">mtplx pull {daemon?.model ?? '<org/repo>'}</span>.
          </p>
        )}
        {triedMissing && packs.length > 0 && (
          <p className="text-xs text-content-muted leading-relaxed">
            {daemon!.model!.split('/').pop()} is not downloaded. Pick a model you have, or download it in the MTPLX app.
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <p className="text-xs text-content-tertiary">Server address</p>
        <div className="flex items-center gap-2">
          <input
            aria-label="MTPLX server address"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="http://127.0.0.1:8000"
            spellCheck={false}
            className={field}
          />
          <button className={small} disabled={busy || !url.trim() || url.trim() === baseUrl} onClick={() => void apply({ mtplxBaseUrl: url.trim() })}>
            Save and retry
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <button className={`${small} flex items-center gap-1.5`} disabled={finding} onClick={() => void find()}>
            <Search className="w-3 h-3" />
            {finding ? 'Looking…' : 'Find a running server'}
          </button>
          <button className={`${small} flex items-center gap-1.5`} disabled={busy} onClick={() => void apply({})}>
            <Play className="w-3 h-3" />
            Start MTPLX
          </button>
        </div>
        {found !== null && !finding && usable.length === 0 && blocked.length === 0 && (
          <p className="text-xs text-content-muted">Nothing is serving on this machine yet.</p>
        )}
        {usable.map((s) => (
          <button
            key={s.port}
            onClick={() => void use(s)}
            disabled={busy}
            className="flex items-center gap-2 px-2.5 py-1.5 rounded-md border border-accent-800/50 bg-accent-900/20 hover:bg-accent-900/40 text-left transition-colors"
          >
            <Check className="w-3 h-3 text-accent-400 shrink-0" />
            <span className="min-w-0 truncate text-xs font-mono text-content-secondary" title={`127.0.0.1:${s.port}${s.models[0] ? ` · ${s.models[0]}` : ''}`}>
              127.0.0.1:{s.port}{s.models[0] ? ` · ${s.models[0]}` : ''}
            </span>
            <span className="ml-auto shrink-0 whitespace-nowrap text-xs text-accent-400">Use this</span>
          </button>
        ))}
        {blocked.map((s) => (
          <p key={s.port} className="text-xs text-content-muted leading-relaxed">
            Found a server on port {s.port}, but that port is blocked for chat. Restart MTPLX on another port, for example 8000.
          </p>
        ))}
      </div>

      {notFound && (
        <div className="flex flex-col gap-1.5">
          <p className="text-xs text-content-tertiary">Path to the mtplx command</p>
          <div className="flex items-center gap-2">
            <input
              aria-label="Path to the mtplx command"
              value={binPath}
              onChange={(e) => setBinPath(e.target.value)}
              placeholder="/Users/you/.local/bin/mtplx"
              spellCheck={false}
              className={field}
            />
            <button className={small} disabled={busy || !binPath.trim()} onClick={() => void apply({ mtplxBinaryPath: binPath.trim() })}>
              Save and start
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
