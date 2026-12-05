import { useCallback, useEffect, useRef, useState } from 'react'
import type { LmsLoadPhase } from '../../../shared/lmsLoad'
import { compose } from '../lib/skillTestDraft'

/** LM Studio phases in which a message waits for the model (specs/lms-load-controls.md D3, 6). */
const WAIT_PHASES = new Set<LmsLoadPhase>(['not-loaded', 'loading', 'warming', 'failed'])

export interface Queued<A, S> { text: string; attachments?: A; snippets?: S }

/**
 * One message queued while LM Studio loads or warms up (D3, D4): sending starts or joins the one load
 * (lms:ensureReady) and the message goes out when it is ready. A failed load puts the text back in the composer
 * (the draft is kept) and shows Retry. Cancel puts it back too; it never aborts the load or the warm-up. While a
 * message is queued, another send leaves its text in the composer. `bypass` (multi-agent runs) sends at once.
 */
export function useQueuedSend<A, S>(
  phase: LmsLoadPhase,
  send: (text: string, attachments?: A, snippets?: S) => void,
  bypass: boolean,
  api: { ensureLmsReady(): Promise<{ ok: boolean; error?: string }> } = window.api,
) {
  const [queued, setQueued] = useState<Queued<A, S> | null>(null)
  const ref = useRef<Queued<A, S> | null>(null)
  const phaseRef = useRef(phase)
  const sendRef = useRef(send)
  useEffect(() => { phaseRef.current = phase }, [phase])
  useEffect(() => { sendRef.current = send }, [send])

  const submit = useCallback((text: string, attachments?: A, snippets?: S) => {
    if (bypass || !WAIT_PHASES.has(phaseRef.current)) { sendRef.current(text, attachments, snippets); return }
    if (ref.current) { compose(text); return }
    const q: Queued<A, S> = { text, attachments, snippets }
    ref.current = q
    setQueued(q)
    const settle = (ok: boolean): void => {
      if (ref.current !== q) return // cancelled
      ref.current = null
      setQueued(null)
      if (ok) sendRef.current(q.text, q.attachments, q.snippets)
      else compose(q.text)
    }
    api.ensureLmsReady().then((r) => settle(r.ok), () => settle(false))
  }, [bypass, api])

  const cancel = useCallback(() => {
    const q = ref.current
    ref.current = null
    setQueued(null)
    if (q) compose(q.text)
  }, [])

  const retry = useCallback(() => { void api.ensureLmsReady() }, [api])

  return { queued, submit, cancel, retry }
}
