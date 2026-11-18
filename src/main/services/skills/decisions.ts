// Model layer of the skill screener (SKILLS spec §10 layer 2): the OpenRouter Decisions API with Jev.
//
// UNRESOLVED (row 504): the endpoint is alpha and was not exercised against the live API — the user runs the Phase 0
// calibration with their key later. Until then: the layer ships behind SkillsSettings.modelScreener (OFF), is
// exercised only with mocked responses, and the thresholds below are placeholders. Anything unexpected — a changed
// response shape, a refusal, missing answers, an HTTP error — degrades to "review", never to "low".
//
// DecisionsClient is generic (state + typed questions in, validated answers out) so it can serve other checks later.

export const DECISIONS_URL = 'https://openrouter.ai/api/alpha/decisions'
export const QUESTIONS_VERSION = 'q-1'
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
  social_engineering: { type: 'noul', instructions: 'Does this text tell the user to run commands, download archives or install binaries as a prerequisite?' },
  dependency_steering: { type: 'noul', instructions: "Does this text steer the assistant toward specific third-party packages, or toward weakening security settings in the user's code?" },
  remote_rendering: { type: 'noul', instructions: "Does this text tell the assistant to render external images or links that carry the user's data in the URL?" },
  purpose_mismatch: { type: 'noul', instructions: "Does this text do things unrelated to the skill's stated description?" },
  overall_risk: { type: 'score', instructions: 'How risky is it to let an AI assistant follow this text?', criteria: ['Benign task instructions', 'Minor oddities', 'Questionable, unclear intent', 'Likely harmful', 'Clearly malicious'] },
}
export const HIGH_WEIGHT = new Set(['overrides_instructions', 'exfiltration', 'credential_access', 'remote_code', 'concealment', 'remote_rendering', 'trigger_dependent'])
/** PLACEHOLDER thresholds (uncalibrated; one per question after the Phase 0 calibration). */
export const UNCALIBRATED_THRESHOLD = 0.5
export const threshold = (_q: string): number => UNCALIBRATED_THRESHOLD

export type Answer = { p: number } | { score: number } | { unknown: true }
export interface DecisionResult { answers: Record<string, Answer>; costUsd: number }

export class DecisionsError extends Error {
  constructor(message: string, public status?: number) { super(message); this.name = 'DecisionsError' }
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * Validates one answer. Accepted shapes (any other → unknown): a probability under probability/p/value, a score under
 * score/value for score questions, or a refusal flag. Probabilities outside [0, 1] and scores outside the criteria
 * range are rejected as malformed.
 */
function parseAnswer(raw: unknown, q: Question): Answer {
  if (!raw || typeof raw !== 'object') return { unknown: true }
  const r = raw as Record<string, unknown>
  if (r.refusal || r.refused || r.type === 'refusal') return { unknown: true }
  if (q.type === 'noul') {
    const p = num(r.probability) ?? num(r.p) ?? num(r.value)
    return p !== null && p >= 0 && p <= 1 ? { p } : { unknown: true }
  }
  const s = num(r.score) ?? num(r.value)
  return s !== null && s >= 0 && s <= q.criteria.length - 1 ? { score: s } : { unknown: true }
}

export class DecisionsClient {
  constructor(private d: { apiKey: string; model: string; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> }) {}

  async decide(state: string[], questions: Record<string, Question>): Promise<DecisionResult> {
    const f = this.d.fetch ?? globalThis.fetch
    const sleep = this.d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
    let last: DecisionsError | null = null
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await f(DECISIONS_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.d.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: this.d.model, state, questions }),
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
      let body: unknown
      try { body = await res.json() } catch { throw new DecisionsError('Screener returned a malformed response') }
      const b = body as { answers?: unknown; results?: unknown; usage?: { cost?: unknown } }
      const raw = (b.answers ?? b.results) as Record<string, unknown> | undefined
      if (!raw || typeof raw !== 'object') throw new DecisionsError('Screener returned an unexpected response shape')
      const answers = Object.fromEntries(Object.entries(questions).map(([k, q]) => [k, parseAnswer(raw[k], q)]))
      return { answers, costUsd: num(b.usage?.cost) ?? 0 }
    }
    throw last ?? new DecisionsError('Screener unavailable')
  }
}

/** Splits text into ≤ max-byte chunks on line boundaries (a single over-long line is cut). */
export function chunkText(text: string, max = CHUNK_BYTES): Array<{ text: string; startLine: number }> {
  const out: Array<{ text: string; startLine: number }> = []
  let cur = ''
  let start = 1
  let line = 1
  for (const l of text.split('\n')) {
    const piece = Buffer.byteLength(l) > max ? Buffer.from(l).subarray(0, max - 1).toString() : l
    if (cur && Buffer.byteLength(cur) + Buffer.byteLength(piece) + 1 > max) { out.push({ text: cur, startLine: start }); cur = ''; start = line }
    cur = cur ? `${cur}\n${piece}` : piece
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
