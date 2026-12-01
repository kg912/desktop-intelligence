// A multi-agent run's worker shell views (specs/agent-shell-v3.md 3.7, V13): the stored ones when the run opens (a
// finished or resumed run too), then live ones as calls finish. Keyed by the tool call id the timeline already has.
import { useEffect, useState } from 'react'
import type { ShellCallView } from '../../../shared/shellView'

export type ShellViews = Map<string, { agentId: string; view: ShellCallView }>

export function useShellViews(chatId: string | null | undefined, runId: string | null | undefined): ShellViews {
  const [views, setViews] = useState<ShellViews>(() => new Map())
  useEffect(() => {
    setViews(new Map())
    if (!chatId || !runId || !window.api?.shellCallViews) return
    let live = true
    Promise.resolve(window.api.shellCallViews(chatId, runId)).then((stored) => {
      if (live && Array.isArray(stored)) setViews((m) => new Map([...stored.map((s) => [s.view.callId, s] as const), ...m]))
    }).catch(() => {})
    const off = window.api.onShellCallView?.((p) => {
      if (p.runId === runId) setViews((m) => new Map(m).set(p.callId, { agentId: p.agentId, view: p.view }))
    })
    return () => { live = false; off?.() }
  }, [chatId, runId])
  return views
}
