// Terminal classification (spec §3.1) and invariants I1–I12 (§3.2). classify() is observation-based: what the
// renderer saw (chunks, errors, end payload) against the ground truth of what the fake backend served.
import type { TurnOutcome } from './harness'
import type { Scenario } from './script'
import { isCleanCompletion } from './wire'

export type TerminalClass = 'COMPLETE' | 'STOPPED_BY_USER' | 'INCOMPLETE_SURFACED' | 'SILENT_TRUNCATION'

/** The answer text the user would see: reasoning removed (split at the last </think>, unclosed = all reasoning). */
export function answerText(text: string): string {
  const open = text.indexOf('<think>')
  if (open === -1) return text
  const close = text.lastIndexOf('</think>')
  return close === -1 ? text.slice(0, open) : text.slice(0, open) + text.slice(close + '</think>'.length)
}

type Classifiable = Pick<TurnOutcome, 'end' | 'errors' | 'stopAt' | 'lastClean' | 'answer'>

export function classify(o: Classifiable): TerminalClass {
  const end = o.end
  if (o.stopAt !== null && (end?.endReason === 'aborted' || (end?.aborted && !end?.endReason))) return 'STOPPED_BY_USER'
  const surfaced = o.errors.length > 0 || (!!end?.endReason && end.endReason !== 'stop') || !!end?.notice
  if (surfaced) return 'INCOMPLETE_SURFACED'
  if (o.lastClean && o.answer.trim()) return 'COMPLETE'
  return 'SILENT_TRUNCATION'
}

/** Virtual ms within which Stop must end the turn (I10). */
export const STOP_BOUND_MS = 2_000
/** Requests one turn may make at most (I8). */
export const MAX_REQUESTS_PER_TURN = 40

type Msg = { role?: string; content?: unknown; tool_calls?: Array<{ id?: string; function?: { arguments?: unknown } }>; tool_call_id?: string }

/** Every violated invariant, as "In: reason". Empty = the turn satisfied I1–I12 as far as they are generic. */
export function checkInvariants(o: TurnOutcome, sc: Scenario): string[] {
  const v: string[] = []
  // I1
  if (o.endCount !== 1) v.push(`I1: ${o.endCount} CHAT_STREAM_END events`)
  if (!o.sendResolved) v.push(`I1: send() ${o.sendThrew ? `threw: ${String((o.sendThrew as Error)?.message ?? o.sendThrew)}` : 'never settled'}`)
  // I2
  if (o.terminal === 'SILENT_TRUNCATION') v.push('I2: silent truncation')
  // I3
  const incompleteMarker = !!o.end && (o.end.aborted === true || (!!o.end.endReason && o.end.endReason !== 'stop'))
  if (o.terminal !== 'COMPLETE' && o.text.trim() && !incompleteMarker) v.push('I3: partial content without an incomplete marker')
  // I4
  if (o.text.includes('AFTER_ERROR')) v.push('I4: content after an in-band error was appended')
  // I5: when request i showed nothing (no chunk or tool event before request i+1), the next request is a retry and must
  // be identical; once something was shown, the next request must not be the same request re-issued silently.
  for (let i = 0; i + 1 < o.requests.length; i++) {
    const a = o.requests[i], b = o.requests[i + 1]
    const script = sc.requests[Math.min(i, sc.requests.length - 1)]
    if (a.state === 'http' && script?.end.kind === 'http' && script.end.status !== 429 && script.end.status < 500) continue // 4xx: U06 changes the request on purpose
    const same = JSON.stringify(a.body) === JSON.stringify(b.body)
    const shown = o.events.slice(a.eventIndex, b.eventIndex).some((e) => e.channel === 'chat:streamChunk' || e.channel === 'chat:streamToolStart')
    const failed = a.state === 'http' || (!!script && !script.steps.some((s) => 'toolCall' in s) && !isCleanCompletion(script))
    if (failed && !shown && !same) v.push(`I5: retry ${i + 1} is not identical to request ${i}`)
    if (shown && same) v.push(`I5: request ${i} failed after content and was re-issued unchanged`)
  }
  // I8
  if (o.requests.length > MAX_REQUESTS_PER_TURN) v.push(`I8: ${o.requests.length} requests in one turn`)
  if (o.settledAt === null) v.push('I8: turn did not end within the virtual time cap')
  // I9: only when every request reported full usage and was read to its end (an in-band error ends reading, I4).
  const noErrors = sc.requests.every((q) => !q.steps.some((st) => 'errorChunk' in st))
  const usages = o.requests.map((_, i) => usageOf(sc, i))
  if (noErrors && o.requests.length && o.end && usages.every((u) => u && u.prompt_tokens !== undefined && u.completion_tokens !== undefined) && o.requests.every((r) => r.state === 'closed' && !r.truncated)) {
    const lastPrompt = usages[usages.length - 1]!.prompt_tokens
    const sum = usages.reduce((n, u) => n + (u!.completion_tokens ?? 0), 0)
    if (o.end.promptTokens !== lastPrompt) v.push(`I9: promptTokens ${o.end.promptTokens} ≠ last reported ${lastPrompt}`)
    if (o.end.totalTokens !== sum) v.push(`I9: totalTokens ${o.end.totalTokens} ≠ summed completion tokens ${sum}`)
  }
  // I10
  if (o.stopAt !== null && o.settledAt !== null && o.settledAt >= o.stopAt) {
    if (o.settledAt - o.stopAt > STOP_BOUND_MS) v.push(`I10: Stop took ${o.settledAt - o.stopAt} ms`)
    if (o.requests.some((r) => r.t > o.stopAt!)) v.push('I10: a request started after Stop')
    if (o.toolCalls.some((t) => t.t > o.stopAt!)) v.push('I10: a tool started after Stop')
  }
  if (o.requests.some((r) => r.state === 'open')) v.push('I10: a response stream was left open')
  // I11 + I12: every request body.
  for (const r of o.requests) {
    const msgs = (r.body.messages ?? []) as Msg[]
    msgs.forEach((m, i) => {
      for (const call of m.tool_calls ?? []) {
        if (!msgs.slice(i + 1).some((n) => n.role === 'tool' && (n.tool_call_id === call.id || n.tool_call_id === undefined)))
          v.push(`I11: tool call ${call.id} in request ${r.index} has no result`)
        const args = call.function?.arguments
        if (typeof args === 'string') { try { JSON.parse(args) } catch { v.push(`I12: request ${r.index} echoes invalid tool arguments`) } }
      }
    })
    if (!msgs.length) v.push(`I12: request ${r.index} has no messages`)
    const unlimited = !!sc.setup?.settings?.unlimitedOutputTokens
    const opts = r.body.options as Record<string, unknown> | undefined
    const hasMax = 'max_tokens' in r.body || (!!opts && 'num_predict' in opts)
    if (unlimited && hasMax) v.push(`I12: request ${r.index} sets max_tokens while unlimited`)
    if (!unlimited && !hasMax) v.push(`I12: request ${r.index} has no max_tokens`)
  }
  return [...new Set(v)]
}

function usageOf(sc: Scenario, i: number) {
  const script = sc.requests[Math.min(i, sc.requests.length - 1)]
  const u = script?.steps.filter((s): s is Extract<typeof s, { usage: unknown }> => 'usage' in s)
  return u?.length ? u[u.length - 1].usage : undefined
}
