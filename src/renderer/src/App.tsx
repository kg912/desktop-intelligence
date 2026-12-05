import { useEffect, useState, useCallback } from 'react'
import { ConnectionStatus } from './components/ConnectionStatus'
import { Layout } from './components/layout/Layout'
import { FirstLaunchModal } from './components/settings/FirstLaunchModal'
import { PrintChatView } from './components/chat/PrintChatView'
import { useModelConnection } from './hooks/useModelConnection'
import { useModelStore } from './store/ModelStore'
import type { DaemonState } from '../../shared/types'

export default function App() {
  // The hidden export window loads this same bundle with ?print=<chatId>.
  // Render PrintChatView instead and skip first-launch / daemon bootstrapping
  // entirely — that window never talks to LM Studio.
  const printChatId = new URLSearchParams(window.location.search).get('print')
  if (printChatId) {
    return <PrintChatView chatId={printChatId} />
  }
  return <MainApp />
}

function MainApp() {
  const { status, error, retry } = useModelConnection()
  const { setSelectedModel } = useModelStore()

  const [appVisible,  setAppVisible]  = useState(false)
  // "Continue without a model" on the connection screen: the user chose to enter the app with the backend down.
  const [skipOverlay, setSkipOverlay] = useState(false)
  const [firstLaunch, setFirstLaunch] = useState<boolean | null>(null)
  const [daemonState, setDaemonState] = useState<DaemonState>({
    phase: 'idle', error: null, stderr: null
  })

  // Determine first-launch status.
  // For returning users, also restore the saved model ID into the store.
  useEffect(() => {
    window.api.isFirstLaunch()
      .then(async (isFirst) => {
        if (!isFirst) {
          // Returning user — restore model ID into the store so TopBar shows it.
          // When NVIDIA is the active backend, use nvidiaModel not the LM Studio modelId.
          try {
            const backend = await window.api.getBackendSettings()
            if (backend.provider === 'nvidia') {
              if (backend.nvidiaModel) setSelectedModel(backend.nvidiaModel)
            } else if (backend.provider === 'ollama') {
              if (backend.ollamaModel) setSelectedModel(backend.ollamaModel)
            } else if (backend.provider === 'openrouter') {
              if (backend.openrouterModel) setSelectedModel(backend.openrouterModel)
            } else if (backend.provider === 'mtplx') {
              if (backend.mtplxModel) {
                setSelectedModel(backend.mtplxModel)
              } else {
                // No saved model. This is reachable whenever the Backend
                // Settings panel never completed a successful model fetch, so
                // its auto-select-first-model never fired — leaving the TopBar
                // permanently blank with nothing to recover it. Ask the server
                // directly and adopt whatever it has installed.
                const result = await window.api.getMtplxModels(backend.mtplxBaseUrl)
                const first  = result.models?.[0]
                if (first) {
                  setSelectedModel(first)
                  // Persist so later launches skip this round-trip entirely.
                  await window.api.saveBackendSettings({ mtplxModel: first })
                }
              }
            } else {
              const cfg = await window.api.getModelConfig()
              if (cfg.modelId) setSelectedModel(cfg.modelId)
            }
          } catch {
            // Non-fatal by design — covers the MTPLX live fallback too. If the
            // server is unreachable we leave selectedModel unset exactly as
            // before rather than blocking startup on it.
          }
        }
        setFirstLaunch(isFirst)
      })
      .catch(() => setFirstLaunch(false))
  }, [setSelectedModel])

  // Show app shell once model is ready
  useEffect(() => {
    if ((status === 'ready' || status === 'not-loaded' || skipOverlay) && !appVisible) {
      const t = setTimeout(() => setAppVisible(true), skipOverlay ? 0 : 300)
      return () => clearTimeout(t)
    }
    return undefined
  }, [status, appVisible, skipOverlay])

  // Daemon error banner state
  useEffect(() => {
    window.api.getDaemonState().then(setDaemonState).catch(console.error)
    return window.api.onDaemonStateChange(setDaemonState)
  }, [])

  // Called by FirstLaunchModal once the model has been loaded successfully
  const handleFirstLaunchComplete = useCallback((modelId: string) => {
    setSelectedModel(modelId)
    setFirstLaunch(false)
    // Trigger an immediate connection poll so ConnectionStatus transitions fast
    window.api.forcePoll().catch(console.error)
  }, [setSelectedModel])

  // Still determining first-launch status — render nothing to avoid flicker
  if (firstLaunch === null) return null

  // Suppress unused variable warning for daemonState (banner is P1 OPEN)
  void daemonState

  return (
    <div className="h-full w-full bg-background relative overflow-hidden">

      {/* ── First-launch onboarding (replaces polling overlay on first run) ── */}
      {firstLaunch ? (
        <FirstLaunchModal onComplete={handleFirstLaunchComplete} />
      ) : (
        /* ── Connection overlay (returning users only) ── */
        <ConnectionStatus
          status={skipOverlay ? 'ready' : status}
          error={error}
          onRetry={retry}
          onContinue={() => setSkipOverlay(true)}
          onAdoptModel={setSelectedModel}
        />
      )}

      {/* ── Daemon error banner — disabled (P1 OPEN: never clears after recovery) ── */}

      {/* ── App shell — CSS transition so preview env can't block it ── */}
      <div
        className="h-full w-full transition-opacity duration-500"
        style={{ opacity: appVisible ? 1 : 0, pointerEvents: appVisible ? 'auto' : 'none' }}
      >
        <Layout />
      </div>
    </div>
  )
}
