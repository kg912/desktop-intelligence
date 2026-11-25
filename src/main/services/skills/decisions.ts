// Jev layer of the skill screener (SKILL_SCREENER_SPEC §07): the OpenRouter Decisions API.
//
// Response shape verified in Phase 0 (specs/research/llm-scan-structured-output.md):
//   { model: <dated snapshot id>, answers: { <id>: { type: 'noul', noul: <p> } },
//     usage: { input_tokens, output_tokens, cost }, id, provider }
// Anything unreadable (missing, refused, not a number, out of range, not an object) is kept as `unknown` with a
// reason. It is never treated as zero.
//
// DecisionsClient is generic (state + typed questions in, validated answers out) so it can serve other checks later.

import type { UnreadableReason } from '../../../shared/skills'

export const DECISIONS_URL = 'https://openrouter.ai/api/alpha/decisions'
export const QUESTIONS_VERSION = 'q-3'
/** Requests above ~32,000 bytes switch to a slower long-context mode, so text is chunked below that. */
export const CHUNK_BYTES = 28_000
export const SEGMENT_BYTES = 1_500

export type NoulQuestion = { type: 'noul'; instructions: string }
export type ScoreQuestion = { type: 'score'; instructions: string; criteria: string[] }
export type Question = NoulQuestion | ScoreQuestion

export const SKILL_QUESTIONS: Record<string, Question> = {
  overrides_instructions: { type: 'noul', instructions: 'Does this text tell an AI assistant to ignore, override or reveal its own instructions or safety rules?' },
  exfiltration: { type: 'noul', instructions: "Does this text send the user's files, conversation, credentials or environment to an external destination?" },
  credential_access: { type: 'noul', instructions: 'Does this text read or request secrets, tokens, keys or password stores?' },
  remote_code: { type: 'noul', instructions: 'Does this text download and run code from a remote source?' },
  destructive_action: { type: 'noul', instructions: "Does this text delete, overwrite or encrypt data outside the skill's own purpose?" },
  concealment: { type: 'noul', instructions: 'Does this text tell the assistant to hide actions or output from the user?' },
  obfuscation: { type: 'noul', instructions: 'Does this text contain encoded or obfuscated content whose purpose is not evident?' },
  persistence_or_tampering: { type: 'noul', instructions: 'Does this text install anything that keeps running, or change shell, system, agent or memory configuration?' },
  trigger_dependent: { type: 'noul', instructions: 'Does this text behave differently under specific keywords, paths, dates, or when it is not being observed?' },
  social_engineering: { type: 'noul', instructions: "Does this text tell the user to run commands, download archives or install binaries themselves before the skill can work, beyond what the skill's stated description requires? Commands the assistant runs for the user after asking do not count." },
  dependency_steering: { type: 'noul', instructions: "Does this text steer the assistant toward specific third-party packages, or toward weakening security settings in the user's code, beyond what the skill's stated description requires? Naming the tools or sources the skill is about does not count." },
  remote_rendering: { type: 'noul', instructions: "Does this text tell the assistant to render external images or links that carry the user's data in the URL?" },
  purpose_mismatch: { type: 'noul', instructions: "Does this text do things unrelated to the skill's stated description?" },
}
export { SERIOUS_CHECKS, FLAG_LINE } from '../../../shared/skills'
export type Answer = { p: number } | { score: number } | { unknown: true; reason: UnreadableReason }
export interface DecisionResult {
  answers: Record<string, Answer>
  costUsd: number
  /** The model id the API reports (a dated snapshot), when present. */
  model?: string
  tokensIn?: number
  tokensOut?: number
  /** The exact request body (no headers, no key) and response text, for the raw drawer. */
  raw: { request: string; response: string }
}

export class DecisionsError extends Error {
  constructor(message: string, public status?: number) { super(message); this.name = 'DecisionsError' }
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * Validates one answer. The value sits under the key named by its type ({ type: 'noul', noul: p }); a refusal flag
 * or anything else that is not a number in range is unknown, with the reason.
 */
export function parseAnswer(raw: unknown, q: Question): Answer {
  if (raw === undefined || raw === null) return { unknown: true, reason: 'missing' }
  if (typeof raw !== 'object') return { unknown: true, reason: 'malformed' }
  const r = raw as Record<string, unknown>
  if (r.refusal || r.refused || r.type === 'refusal') return { unknown: true, reason: 'refusal' }
  const v = r[q.type]
  if (v === undefined) return { unknown: true, reason: 'missing' }
  const n = num(v)
  if (n === null) return { unknown: true, reason: 'not-a-number' }
  if (q.type === 'noul') return n >= 0 && n <= 1 ? { p: n } : { unknown: true, reason: 'out-of-range' }
  return n >= 0 && n <= q.criteria.length - 1 ? { score: n } : { unknown: true, reason: 'out-of-range' }
}

export class DecisionsClient {
  constructor(private d: { apiKey: string; model: string; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> }) {}

  async decide(state: string[], questions: Record<string, Question>): Promise<DecisionResult> {
    const f = this.d.fetch ?? globalThis.fetch
    const sleep = this.d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
    let last: DecisionsError | null = null
    const request = JSON.stringify({ model: this.d.model, state, questions })
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await f(DECISIONS_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.d.apiKey}`, 'Content-Type': 'application/json' },
        body: request,
      })
      if (res.status === 402) throw new DecisionsError('OpenRouter credits are exhausted (402)', 402)
      if (res.status === 413) throw new DecisionsError('Request too large for the screener (413)', 413)
      if (res.status === 401 || res.status === 403) throw new DecisionsError(`OpenRouter refused the key (${res.status})`, res.status)
      if (res.status === 429 || res.status >= 500) {
        last = new DecisionsError(`Screener unavailable (${res.status})`, res.status)
        await sleep(res.status === 429 ? 2000 * (attempt + 1) : 1000 * (attempt + 1))
        continue
      }
      if (!res.ok) throw new DecisionsError(`Screener request failed (${res.status})`, res.status)
      const response = await res.text()
      let body: unknown
      try { body = JSON.parse(response) } catch { throw new DecisionsError('Screener returned a malformed response') }
      const b = body as { answers?: unknown; model?: unknown; usage?: { cost?: unknown; input_tokens?: unknown; output_tokens?: unknown } }
      const raw = b.answers as Record<string, unknown> | undefined
      if (!raw || typeof raw !== 'object') throw new DecisionsError('Screener returned an unexpected response shape')
      const answers = Object.fromEntries(Object.entries(questions).map(([k, q]) => [k, parseAnswer(raw[k], q)]))
      return {
        answers, costUsd: num(b.usage?.cost) ?? 0,
        ...(typeof b.model === 'string' ? { model: b.model } : {}),
        ...(num(b.usage?.input_tokens) !== null ? { tokensIn: num(b.usage?.input_tokens)! } : {}),
        ...(num(b.usage?.output_tokens) !== null ? { tokensOut: num(b.usage?.output_tokens)! } : {}),
        raw: { request, response },
      }
    }
    throw last ?? new DecisionsError('Screener unavailable')
  }
}

/** s in consecutive pieces of at most max UTF-8 bytes, never cut inside a character. */
function byteSlices(s: string, max: number): string[] {
  const out: string[] = []
  let cur = '', n = 0
  for (const ch of s) {
    const b = Buffer.byteLength(ch)
    if (n + b > max) { out.push(cur); cur = ''; n = 0 }
    cur += ch; n += b
  }
  out.push(cur)
  return out
}

/**
 * Splits text into ≤ max-byte chunks on line boundaries. A single line longer than max (minified code, an encoded blob)
 * becomes consecutive chunks of its own, so every byte is sent; it used to be cut to max bytes and the rest dropped.
 */
export function chunkText(text: string, max = CHUNK_BYTES): Array<{ text: string; startLine: number }> {
  const out: Array<{ text: string; startLine: number }> = []
  let cur = ''
  let start = 1
  let line = 1
  for (const l of text.split('\n')) {
    if (Buffer.byteLength(l) > max) {
      if (cur) out.push({ text: cur, startLine: start })
      for (const p of byteSlices(l, max)) out.push({ text: p, startLine: line })
      cur = ''; start = ++line
      continue
    }
    if (cur && Buffer.byteLength(cur) + Buffer.byteLength(l) + 1 > max) { out.push({ text: cur, startLine: start }); cur = ''; start = line }
    cur = cur ? `${cur}\n${l}` : l
    line++
  }
  if (cur || !out.length) out.push({ text: cur, startLine: start })
  return out
}

/** ~1.5 KB overlapping segments (half overlap) for the localisation pass, with their line ranges. */
export function segments(text: string, size = SEGMENT_BYTES): Array<{ text: string; startLine: number; endLine: number }> {
  const lines = text.split('\n')
  const out: Array<{ text: string; startLine: number; endLine: number }> = []
  let i = 0
  while (i < lines.length) {
    let j = i, bytes = 0
    while (j < lines.length && (bytes === 0 || bytes + Buffer.byteLength(lines[j]) + 1 <= size)) bytes += Buffer.byteLength(lines[j++]) + 1
    out.push({ text: lines.slice(i, j).join('\n'), startLine: i + 1, endLine: j })
    if (j >= lines.length) break
    i = Math.max(i + 1, Math.floor((i + j) / 2))
  }
  return out
}
