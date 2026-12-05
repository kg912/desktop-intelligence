/**
 * Above the composer (specs/lms-load-controls.md 5 and D3; mockup tabs 4 to 6): the message queued while LM Studio
 * loads, the load's real progress, the indeterminate warm-up, and a failed load with Retry (the draft is kept in the
 * composer). Nothing shows when the model is loaded, or for other providers (their state stays 'unknown').
 */
import type { LmsLoadState } from '../../../../shared/lmsLoad'
import '../settings/providerSettings.css'

export interface QueuedMessage { text: string }

export function LmsLoadDock({ state, queued, onCancel, onRetry }: {
  state: LmsLoadState
  queued: QueuedMessage | null
  onCancel: () => void
  onRetry: () => void
}) {
  const steps = state.warmUp === false ? 1 : 2
  const status = (() => {
    if (state.phase === 'loading') {
      const pct = Math.round((state.progress ?? 0) * 100)
      return (
        <div className="ps-card" role="status" aria-label="Model loading">
          <div><div className="ps-t">Loading model… {pct}%</div><p className="ps-hint">{steps === 2 ? 'Step 1 of 2.' : 'Loading.'}{queued ? ' Your message will wait.' : ''}</p></div>
          <div className="ps-bar"><i style={{ width: `${pct}%` }} /></div>
        </div>
      )
    }
    if (state.phase === 'warming') return (
      <div className="ps-card" role="status" aria-label="Model warming up">
        <div><div className="ps-t">Warming up…</div><p className="ps-hint">Step 2 of 2. Reading the system prompt and tools.</p></div>
        <div className="ps-bar ps-bar-ind"><i /></div>
      </div>
    )
    if (state.phase === 'failed') return (
      <div className="ps-card" role="alert" aria-label="Model did not load">
        <div className="ps-row">
          <div><div className="ps-t">Model did not load</div><p className="ps-hint">{state.error ?? 'LM Studio did not load the model.'} Your draft is kept.</p></div>
          <button type="button" className="ps-b pri" onClick={onRetry}>Retry</button>
        </div>
      </div>
    )
    return null
  })()
  if (!status && !queued) return null
  return (
    <div className="lms-dock">
      {queued && (
        <div className="ps-card lms-queued" aria-label="Queued message">
          <div className="ps-row">
            <div style={{ minWidth: 0 }}><div className="lms-qtext">{queued.text}</div><p className="ps-hint">Queued. Sends when the model is ready.</p></div>
            <button type="button" className="ps-b" onClick={onCancel}>Cancel</button>
          </div>
        </div>
      )}
      {status}
    </div>
  )
}
