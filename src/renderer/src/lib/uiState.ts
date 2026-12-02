import { createContext } from 'react'

/**
 * Expanded state and similar per-block UI state, in a store keyed by block id instead of component state, so it
 * survives a row unmounting (specs/chat-renderer-rebuild.md 5.4). Cleared on chat switch.
 *
 * A default follows today's live rule while the block can still change, and is frozen the first time it is read for a
 * finished block: a later rebuild never flips it.
 */
export interface UiState {
  expanded(id: string, liveDefault: boolean, final: boolean): boolean
  setExpanded(id: string, open: boolean): void
  get<T = unknown>(key: string): T | undefined
  set(key: string, value: unknown): void
  subscribe(fn: () => void): () => void
  clear(): void
}

export function createUiState(): UiState {
  const values = new Map<string, unknown>()
  const listeners = new Set<() => void>()
  const set = (key: string, value: unknown): void => {
    if (values.get(key) === value && values.has(key)) return
    values.set(key, value)
    for (const fn of listeners) fn()
  }
  return {
    expanded(id, liveDefault, final) {
      const own = values.get(`open:${id}`)
      if (typeof own === 'boolean') return own
      const frozen = values.get(`default:${id}`)
      if (typeof frozen === 'boolean') return frozen
      if (final) values.set(`default:${id}`, liveDefault) // silent: reading never notifies
      return liveDefault
    },
    setExpanded: (id, open) => set(`open:${id}`, open),
    get: <T,>(key: string) => values.get(key) as T | undefined,
    set,
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn) } },
    clear() { values.clear(); for (const fn of listeners) fn() },
  }
}

/** The chat list's store; null outside the list (components then keep their own state). */
export const UiStateCtx = createContext<UiState | null>(null)
