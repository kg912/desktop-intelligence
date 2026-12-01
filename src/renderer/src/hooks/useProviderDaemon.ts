import { useCallback, useEffect, useState } from 'react'
import type { DaemonState } from '../../../shared/types'

/** The local providers whose daemon the app starts and stops. */
export type DaemonProvider = 'lmstudio' | 'mtplx'

const channels = (p: DaemonProvider) =>
  p === 'mtplx'
    ? { get: window.api.getMtplxDaemonState, retry: window.api.retryMtplxDaemon, subscribe: window.api.onMtplxDaemonStateChange }
    : { get: window.api.getDaemonState, retry: window.api.retryDaemon, subscribe: window.api.onDaemonStateChange }

/**
 * A local provider's daemon state, followed live. `ready` only when that provider is the one RUNNING (not merely
 * selected in the form) and its daemon has reached 'ready': before that its server is not listening, and a model
 * fetch would fail. Generalised from the MTPLX panel's gating (specs/provider-settings.md 4.4).
 */
export function useProviderDaemon(activeProvider: string, provider: DaemonProvider) {
  const [daemon, setDaemon] = useState<DaemonState>({ phase: 'idle', error: null, stderr: null })

  useEffect(() => {
    const ch = channels(provider)
    ch.get().then(setDaemon).catch(() => { /* non-fatal: the subscription catches up */ })
    return ch.subscribe(setDaemon)
  }, [provider])

  const retry = useCallback(() => {
    channels(provider).retry().then(setDaemon).catch(() => { /* non-fatal: the subscription catches up */ })
  }, [provider])

  return { daemon, ready: activeProvider === provider && daemon.phase === 'ready', retry }
}
