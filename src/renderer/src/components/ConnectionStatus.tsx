import { useEffect, useState, type ReactNode } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Wifi, WifiOff, RefreshCw, AlertCircle } from 'lucide-react'
import type { ModelStatus, BackendProvider, DaemonState } from '../../../shared/types'
import { ConnectionRecovery } from './ConnectionRecovery'
import { ServerOutput } from './ServerOutput'

// Cloud backends never poll a local server — the main process returns a
// synthetic 'ready' state for them, so the overlay must never appear.
const CLOUD_PROVIDERS: readonly BackendProvider[] = ['nvidia', 'ollama', 'openrouter']

const MTPLX_DEFAULT_BASE_URL = 'http://localhost:8000'

/** Human-readable backend name shown in the overlay headings. */
function providerLabel(provider: BackendProvider): string {
  return provider === 'mtplx' ? 'MTPLX' : 'LM Studio'
}

/**
 * host:port shown under "Polling …". LM Studio's port is fixed; MTPLX's is
 * user-configurable, so it is derived from the saved base URL.
 */
function providerHostDisplay(provider: BackendProvider, mtplxBaseUrl: string): string {
  if (provider !== 'mtplx') return 'localhost:1234'
  try {
    return new URL(mtplxBaseUrl || MTPLX_DEFAULT_BASE_URL).host
  } catch {
    // Unparseable saved value — fall back to the documented default rather
    // than rendering a broken string.
    return new URL(MTPLX_DEFAULT_BASE_URL).host
  }
}

/**
 * The daemon that starts the active local server (lms / mtplx serve): its phase, error, the model it tried, the
 * command it ran and what that printed. Null for cloud backends and when the preload lacks the API.
 */
function useDaemonState(provider: BackendProvider): DaemonState | null {
  const [daemon, setDaemon] = useState<DaemonState | null>(null)
  useEffect(() => {
    setDaemon(null)
    if (provider !== 'mtplx' && provider !== 'lmstudio') return
    const api = window.api
    let off: (() => void) | undefined
    try {
      const get = provider === 'mtplx' ? api.getMtplxDaemonState : api.getDaemonState
      off = (provider === 'mtplx' ? api.onMtplxDaemonStateChange : api.onDaemonStateChange)?.(setDaemon)
      void Promise.resolve(get?.()).then((s) => s && setDaemon(s)).catch(() => undefined)
    } catch { /* preload without the daemon API */ }
    return () => off?.()
  }, [provider])
  return daemon
}

// ----------------------------------------------------------------
// Phase variants for Framer Motion
// ----------------------------------------------------------------
const overlayVariants = {
  initial:  { opacity: 0 },
  animate:  { opacity: 1, transition: { duration: 0.3 } },
  exit:     { opacity: 0, transition: { duration: 0.4, ease: 'easeInOut' } }
}

const cardVariants = {
  initial:  { opacity: 0, scale: 0.96, y: 16 },
  animate:  {
    opacity: 1, scale: 1, y: 0,
    transition: { duration: 0.4, ease: [0.16, 1, 0.3, 1] }
  },
  exit:     {
    opacity: 0, scale: 0.98, y: -8,
    transition: { duration: 0.35, ease: 'easeIn' }
  }
}

// ----------------------------------------------------------------
// Shared pieces
// ----------------------------------------------------------------

/** Model / server facts: which model the app tried, and where it is looking. */
function ServerFacts({ daemon, hostDisplay }: { daemon: DaemonState | null; hostDisplay: string }) {
  const model = daemon?.model ?? null
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs">
      <dt className="text-content-tertiary">Model</dt>
      <dd className="font-mono text-content-secondary truncate" title={model ?? undefined}>
        {model ?? <span className="text-content-muted">Not reported yet</span>}
      </dd>
      <dt className="text-content-tertiary">Server</dt>
      <dd className="font-mono text-content-secondary">{hostDisplay}</dd>
    </dl>
  )
}

/** Header on the left, two columns below: actions and facts on the left, the server's own output on the right. */
function WideLayout({ header, left, daemon }: { header: ReactNode; left: ReactNode; daemon: DaemonState | null }) {
  return (
    <div className="flex flex-col gap-6">
      {header}
      <div className="grid gap-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="flex flex-col gap-5 min-w-0">{left}</div>
        <ServerOutput command={daemon?.command} log={daemon?.log} />
      </div>
    </div>
  )
}

function ContinueLink({ onContinue }: { onContinue: () => void }) {
  return (
    <button
      onClick={onContinue}
      className="self-start text-xs text-content-tertiary hover:text-content-secondary underline underline-offset-2"
    >
      Continue without a model
    </button>
  )
}

// ----------------------------------------------------------------
// Status-specific sub-components
// ----------------------------------------------------------------

function LoadingView() {
  return (
    <div className="flex flex-col items-center gap-6">
      <motion.div
        className="relative"
        animate={{ rotate: 360 }}
        transition={{ duration: 2, repeat: Infinity, ease: 'linear' }}
      >
        <div className="w-16 h-16 rounded-full border-2 border-surface-border border-t-accent-500"
             style={{ boxShadow: '0 0 20px rgba(220,38,38,0.3)' }} />
      </motion.div>
      <div className="text-center">
        <h2 className="text-lg font-semibold text-content-primary">Initializing</h2>
        <p className="text-sm text-content-tertiary mt-1">Starting up Desktop Intelligence…</p>
      </div>
    </div>
  )
}

function PulsingOrb({ size }: { size: 'sm' | 'lg' }) {
  const [outer, mid, core, icon] = size === 'lg'
    ? ['w-20 h-20', 'w-14 h-14', 'w-10 h-10', 'w-5 h-5']
    : ['w-12 h-12', 'w-9 h-9', 'w-7 h-7', 'w-3.5 h-3.5']
  return (
    <div className={`relative flex items-center justify-center shrink-0 ${outer}`}>
      <motion.div
        className={`absolute ${outer} rounded-full bg-accent-900/30`}
        animate={{ scale: [1, 1.5, 1], opacity: [0.4, 0, 0.4] }}
        transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut' }}
      />
      <motion.div
        className={`absolute ${mid} rounded-full bg-accent-800/40`}
        animate={{ scale: [1, 1.3, 1], opacity: [0.6, 0.1, 0.6] }}
        transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut', delay: 0.2 }}
      />
      <div className={`relative z-10 ${core} rounded-full bg-accent-900/60 flex items-center justify-center`}
           style={{ boxShadow: '0 0 16px rgba(220,38,38,0.5)' }}>
        <Wifi className={`${icon} text-accent-400`} />
      </div>
    </div>
  )
}

function ConnectingView({
  label,
  hostDisplay,
  daemon,
  onContinue
}: {
  label:       string
  hostDisplay: string
  daemon:      DaemonState | null
  onContinue?: () => void
}) {
  const polling = (
    <p className="text-sm text-content-tertiary mt-1">
      Polling <span className="font-mono text-content-secondary">{hostDisplay}</span>
    </p>
  )

  // The app started the server and it is printing: show the load as it happens (a 27B model takes a minute).
  if (daemon?.log?.length) {
    return (
      <WideLayout
        daemon={daemon}
        header={
          <div className="flex items-center gap-4">
            <PulsingOrb size="sm" />
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-content-primary">Connecting to {label}</h2>
              {polling}
            </div>
          </div>
        }
        left={
          <>
            <ServerFacts daemon={daemon} hostDisplay={hostDisplay} />
            {onContinue && <ContinueLink onContinue={onContinue} />}
          </>
        }
      />
    )
  }

  return (
    <div className="flex flex-col items-center gap-6">
      <PulsingOrb size="lg" />
      <div className="text-center">
        <h2 className="text-lg font-semibold text-content-primary">Connecting to {label}</h2>
        {polling}
        <motion.div
          className="flex gap-1 justify-center mt-3"
          initial="start"
          animate="end"
        >
          {[0, 1, 2].map((i) => (
            <motion.div
              key={i}
              className="w-1.5 h-1.5 rounded-full bg-accent-500"
              animate={{ opacity: [0.3, 1, 0.3] }}
              transition={{ duration: 1.2, repeat: Infinity, delay: i * 0.2 }}
            />
          ))}
        </motion.div>
        {/* A cold start can take a minute (the model loads before the server listens): never trap the user behind it. */}
        {onContinue && (
          <div className="mt-4 flex justify-center"><ContinueLink onContinue={onContinue} /></div>
        )}
      </div>
    </div>
  )
}

function QuickFix({ provider }: { provider: BackendProvider }) {
  return (
    <div className="p-3 rounded-lg bg-surface-DEFAULT border border-surface-border">
      <p className="text-xs text-content-tertiary font-medium mb-1 flex items-center gap-1.5">
        <AlertCircle className="w-3 h-3 text-accent-500" />
        Quick fix
      </p>
      {/* These are UI navigation steps for a specific app — they must match
          the backend that is actually offline, not always LM Studio. */}
      {provider === 'mtplx' ? (
        <ol className="text-xs text-content-tertiary space-y-1 list-decimal list-inside">
          <li>Open the MTPLX app</li>
          <li>Click <span className="font-mono text-content-secondary">▶ Start serving</span></li>
          <li>
            Or run <span className="font-mono text-content-secondary">mtplx serve</span> from a terminal
          </li>
        </ol>
      ) : (
        <ol className="text-xs text-content-tertiary space-y-1 list-decimal list-inside">
          <li>Open LM Studio</li>
          <li>Go to <span className="font-mono text-content-secondary">Local Server</span> tab</li>
          <li>Click <span className="font-mono text-content-secondary">Start Server</span></li>
          <li>Load your model in the Local Server tab</li>
        </ol>
      )}
    </div>
  )
}

function OfflineView({
  error,
  onRetry,
  provider,
  label,
  hostDisplay,
  mtplxBaseUrl,
  daemon,
  onContinue,
  onAdoptModel
}: {
  error:    string | null
  onRetry:  () => void
  provider: BackendProvider
  label:    string
  hostDisplay: string
  mtplxBaseUrl: string
  daemon:   DaemonState | null
  onContinue?: () => void
  onAdoptModel?: (model: string) => void
}) {
  // The daemon's own words ("exited with code 1: model is not available locally…") beat a generic "not running".
  const daemonError = daemon?.phase === 'error' && daemon.error && daemon.error !== error ? daemon.error : null

  return (
    <WideLayout
      daemon={daemon}
      header={
        <div className="flex items-start gap-4">
          <motion.div
            animate={{ x: [-2, 2, -2, 2, 0] }}
            transition={{ duration: 0.4, delay: 0.2 }}
            className="shrink-0 w-11 h-11 rounded-full bg-accent-950/60 flex items-center justify-center"
            style={{ boxShadow: '0 0 16px rgba(139,0,0,0.4)' }}
          >
            <WifiOff className="w-5 h-5 text-accent-500" />
          </motion.div>
          <div className="min-w-0 pt-0.5">
            <h2 className="text-lg font-semibold text-content-primary">{label} Offline</h2>
            {error && <p className="text-sm text-content-tertiary mt-1 leading-relaxed break-words">{error}</p>}
            {daemonError && <p className="text-sm text-accent-400/90 mt-1 leading-relaxed break-words">{daemonError}</p>}
          </div>
        </div>
      }
      left={
        <>
          <ServerFacts daemon={daemon} hostDisplay={hostDisplay} />
          {/* The server's own output is more specific than generic steps; show the steps only without it. */}
          {!daemon?.log?.length && <QuickFix provider={provider} />}
          <button
            onClick={onRetry}
            className="self-start flex items-center gap-2 px-4 py-2 rounded-lg
                       bg-accent-900/40 hover:bg-accent-800/50 active:bg-accent-900/60
                       border border-accent-800/50 hover:border-accent-700/60
                       text-accent-400 hover:text-accent-300
                       text-sm font-medium
                       transition-all duration-150
                       focus:outline-none focus:ring-2 focus:ring-accent-600/50"
            style={{ boxShadow: '0 0 12px rgba(139,0,0,0.2)' }}
          >
            <RefreshCw className="w-4 h-4" />
            Retry Connection
          </button>
          <ConnectionRecovery
            provider={provider}
            mtplxBaseUrl={mtplxBaseUrl}
            daemon={daemon}
            onRetry={onRetry}
            onContinue={onContinue}
            onAdoptModel={onAdoptModel}
          />
        </>
      }
    />
  )
}

// ----------------------------------------------------------------
// Main ConnectionStatus overlay
// Renders on top of everything until status === 'ready',
// then fades out to reveal the main chat UI.
// Self-subscribes to model status changes to get the active provider —
// this avoids requiring App.tsx to pass provider as a prop.
// ----------------------------------------------------------------
interface ConnectionStatusProps {
  status:    ModelStatus
  error:     string | null
  onRetry:   () => void
  /** Leave the overlay and use the app without a model. Omitted = no escape link (tests, print view). */
  onContinue?:   () => void
  /** A found server brought its own model name; let the app show it. */
  onAdoptModel?: (model: string) => void
}

export function ConnectionStatus({
  status,
  error,
  onRetry,
  onContinue,
  onAdoptModel
}: ConnectionStatusProps) {
  const [provider, setProvider]         = useState<BackendProvider>('lmstudio')
  const [mtplxBaseUrl, setMtplxBaseUrl] = useState(MTPLX_DEFAULT_BASE_URL)

  useEffect(() => {
    window.api.getBackendSettings()
      .then((s) => {
        setProvider(s.provider)
        setMtplxBaseUrl(s.mtplxBaseUrl ?? MTPLX_DEFAULT_BASE_URL)
      })
      .catch(() => {/* non-fatal */})
  }, [])

  const daemon = useDaemonState(provider)

  // Cloud backends never show this overlay. The main process returns a synthetic
  // 'ready' state for them, but there is a brief window on startup — before the
  // first getModelStatus() resolves — where status is still 'loading' and the
  // overlay would otherwise flash the wrong backend's name.
  // 'not-loaded' (LM Studio reachable, selected model not loaded) is not a blocker: the chat dock shows the load and
  // sending starts it (specs/lms-load-controls.md 6).
  const isVisible = status !== 'ready' && status !== 'not-loaded' && !CLOUD_PROVIDERS.includes(provider)

  const label       = providerLabel(provider)
  const hostDisplay = providerHostDisplay(provider, mtplxBaseUrl)
  const wide        = status === 'offline' || (status === 'connecting' && !!daemon?.log?.length)

  return (
    <AnimatePresence mode="wait">
      {isVisible && (
        <motion.div
          key="connection-overlay"
          variants={overlayVariants}
          initial="initial"
          animate="animate"
          exit="exit"
          className="fixed inset-0 z-50 flex overflow-y-auto px-6 py-12"
          style={{ background: '#0f0f0f' }}
        >
          {/* Subtle red ambient glow in the background */}
          <div
            className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2
                       w-[40rem] h-[40rem] rounded-full pointer-events-none"
            style={{
              background: 'radial-gradient(circle, rgba(139,0,0,0.08) 0%, transparent 70%)'
            }}
          />

          {/* Status card — m-auto centres it, and lets a tall card scroll instead of being clipped at the top */}
          <AnimatePresence mode="wait">
            <motion.div
              key={wide ? `${status}-wide` : status}
              variants={cardVariants}
              initial="initial"
              animate="animate"
              exit="exit"
              className={`relative z-10 m-auto rounded-2xl bg-background-elevated/80 border border-surface-border/50 ${
                wide ? 'w-full max-w-5xl p-8' : 'flex flex-col items-center p-10'
              }`}
              style={{ boxShadow: '0 24px 64px rgba(0,0,0,0.6), 0 0 0 1px rgba(255,255,255,0.03)' }}
            >
              {status === 'loading'    && <LoadingView />}
              {status === 'connecting' && (
                <ConnectingView label={label} hostDisplay={hostDisplay} daemon={daemon} onContinue={onContinue} />
              )}
              {status === 'offline'    && (
                <OfflineView
                  error={error} onRetry={onRetry} provider={provider} label={label} hostDisplay={hostDisplay}
                  mtplxBaseUrl={mtplxBaseUrl} daemon={daemon} onContinue={onContinue} onAdoptModel={onAdoptModel}
                />
              )}
            </motion.div>
          </AnimatePresence>

          {/* App name watermark — only under the small card; the wide one can reach the bottom edge and would show it through */}
          {!wide && (
            <div className="fixed bottom-4 left-0 right-0 text-center pointer-events-none">
              <p className="text-xs text-content-muted tracking-widest uppercase">
                Desktop Intelligence
              </p>
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
