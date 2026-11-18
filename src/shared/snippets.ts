/**
 * Pasted-text snippets (specs/INPUT_BOX_SPEC.html §6). A large paste leaves the text field and travels
 * with the message as { kind: 'snippet', id, text, lines, chars }. On the wire the main process folds each
 * one into the user turn as an untrusted [Document: …] block (system-prompt security rule 1 applies),
 * after the typed text and before the EOS strip.
 */

export interface SnippetAttachment {
  kind:  'snippet'
  id:    string
  text:  string
  lines: number
  chars: number
}

/** A paste becomes a card at ≥ 1,200 characters or ≥ 12 lines; 1,199 chars and 11 lines stay inline. */
export const PASTE_MIN_CHARS = 1_200
export const PASTE_MIN_LINES = 12
/** At most 5 cards per message, and a combined cap; beyond either the paste goes inline with a notice. */
export const MAX_SNIPPETS = 5
export const MAX_SNIPPET_TOTAL_CHARS = 1_000_000

/** Lines as an editor counts them: a trailing newline does not start a new line. */
export function countLines(text: string): number {
  if (!text) return 0
  let n = 1
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++
  return text.endsWith('\n') ? n - 1 : n
}

export function isLargePaste(text: string): boolean {
  return text.length >= PASTE_MIN_CHARS || countLines(text) >= PASTE_MIN_LINES
}

/** Renderer-side estimate (~4 chars per token), labelled approximate in the UI; main counts exactly. */
export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 4)
}

export function makeSnippet(raw: string, id: string): SnippetAttachment {
  const text = raw.replace(/\r\n?/g, '\n')
  return { kind: 'snippet', id, text, lines: countLines(text), chars: text.length }
}

/** Why a paste cannot become another card (null when it can). */
export function snippetRefusal(existing: readonly SnippetAttachment[], text: string): 'count' | 'size' | null {
  if (existing.length >= MAX_SNIPPETS) return 'count'
  const total = existing.reduce((n, s) => n + s.chars, 0)
  return total + text.length > MAX_SNIPPET_TOTAL_CHARS ? 'size' : null
}

export function isSnippet(a: unknown): a is SnippetAttachment {
  return !!a && typeof a === 'object' && (a as { kind?: unknown }).kind === 'snippet'
}

/** The untrusted wrapper the app already uses for document content. */
export function snippetDocument(text: string, n: number): string {
  return `[Document: pasted-text-${n}.txt]\n${text}`
}

/** Main process: fold each message's snippets into its content (typed text first) and drop the field. */
export function foldSnippets<T extends { content: unknown; snippets?: string[] }>(msgs: T[]): Omit<T, 'snippets'>[] {
  return msgs.map((m) => {
    if (!('snippets' in m)) return m
    const { snippets, ...rest } = m
    if (!snippets?.length || typeof rest.content !== 'string') return rest
    const parts = [rest.content, ...snippets.map((t, i) => snippetDocument(String(t), i + 1))].filter(Boolean)
    return { ...rest, content: parts.join('\n\n') }
  })
}
