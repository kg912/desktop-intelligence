/**
 * Builder "Test in chat" (SKILLS §08): the draft forced active on every send until the chip is dismissed.
 * A tiny store (no IPC): the builder sets it, useChat reads it on send, the composer chip shows and clears it.
 */
export interface TestDraft { id: string; name: string; tokens: number }
let current: TestDraft | null = null
const subs = new Set<() => void>()

export const getTestDraft = (): TestDraft | null => current
export function setTestDraft(d: TestDraft | null): void { current = d; for (const f of subs) f() }
export function subscribeTestDraft(f: () => void): () => void { subs.add(f); return () => { subs.delete(f) } }

/** Asks the composer to replace its text (e.g. "/skill-builder "), then focus it. */
export const COMPOSE_EVENT = 'di:compose'
export function compose(text: string): void { window.dispatchEvent(new CustomEvent(COMPOSE_EVENT, { detail: { text } })) }
