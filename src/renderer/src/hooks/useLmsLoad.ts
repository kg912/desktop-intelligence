import { useEffect, useState } from 'react'
import type { LmsLoadState } from '../../../shared/lmsLoad'

const UNKNOWN: LmsLoadState = { phase: 'unknown', model: null, progress: null, error: null }

/** LM Studio's load state (specs/lms-load-controls.md 5, Status), followed live. Unknown where the API is absent. */
export function useLmsLoadState(): LmsLoadState {
  const [state, setState] = useState<LmsLoadState>(UNKNOWN)
  useEffect(() => {
    if (!window.api?.getLmsLoadState) return undefined
    const take = (s: LmsLoadState | undefined): void => { if (s) setState(s) }
    window.api.getLmsLoadState().then(take).catch(() => { /* the subscription catches up */ })
    return window.api.onLmsLoadStateChange(take)
  }, [])
  return state
}
