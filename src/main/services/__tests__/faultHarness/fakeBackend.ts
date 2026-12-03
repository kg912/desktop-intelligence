// Scripted net.fetch: serves one plan per request, writes bytes on the virtual clock, honours the abort signal,
// and logs every request so invariants can inspect what the loop sent and how each response ended.
import type { Terminator } from './script'
import type { Frame } from './wire'

export type BackendPlan = {
  frames: Frame[]
  end: Terminator
  /** Cut writes at these byte offsets of the request's whole body (F09: split frames, split UTF-8). */
  split?: number[]
  /** Deliver only this many bytes, then apply `end` (the truncate-everywhere sweep). */
  truncateAt?: number
}

export type RequestLog = {
  index: number
  url: string
  t: number
  body: Record<string, unknown>
  bytesSent: number
  /** How the response ended: closed by its terminator, aborted by the client, or still open. */
  state: 'open' | 'closed' | 'aborted' | 'reset' | 'http'
  /** The plan was cut short by truncateAt (the sweep): its later frames, usage included, never arrived. */
  truncated: boolean
  /** How many renderer events existed when this request was made (orders requests against events). */
  eventIndex: number
}

const enc = new TextEncoder()
const concat = (xs: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(xs.reduce((n, x) => n + x.length, 0))
  let o = 0
  for (const x of xs) { out.set(x, o); o += x.length }
  return out
}
const abortError = (): Error => Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })

export function makeFakeBackend(plans: Array<BackendPlan | ((body: Record<string, unknown>) => BackendPlan)>, opts: { repeatLast?: boolean; maxRequests?: number; eventCount?: () => number } = {}) {
  const log: RequestLog[] = []
  const maxRequests = opts.maxRequests ?? 64

  async function fetch(url: string, init: { body?: string; signal?: AbortSignal }): Promise<unknown> {
    const index = log.length
    const entry: RequestLog = { index, url, t: Date.now(), body: JSON.parse(init.body ?? '{}'), bytesSent: 0, state: 'open', truncated: false, eventIndex: opts.eventCount?.() ?? 0 }
    log.push(entry)
    const signal = init.signal
    if (signal?.aborted) { entry.state = 'aborted'; throw abortError() }
    const raw = plans[index] ?? (opts.repeatLast ? plans[plans.length - 1] : undefined)
    const plan = typeof raw === 'function' ? raw(entry.body) : raw
    if (index >= maxRequests || !plan) {
      entry.state = 'http'
      throw new Error(index >= maxRequests ? `fake backend: more than ${maxRequests} requests in one turn` : `fake backend: no script for request ${index}`)
    }

    if (plan.end.kind === 'http') {
      entry.state = 'http'
      const { status, body, retryAfter } = plan.end
      const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)
      const headers = new Headers(retryAfter !== undefined ? { 'retry-after': String(retryAfter) } : {})
      return { ok: false, status, statusText: `HTTP ${status}`, headers, text: async () => text, body: null }
    }

    // Whole body bytes, then the write boundaries: frame edges plus any scripted split offsets.
    const parts = plan.frames.map((f) => ({ delay: f.delay, bytes: enc.encode(f.text) }))
    const total = parts.reduce((n, p) => n + p.bytes.length, 0)
    const limit = plan.truncateAt ?? total
    entry.truncated = limit < total
    const splits = new Set(plan.split ?? [])
    const writes: Array<{ delay: number; bytes: Uint8Array }> = []
    let offset = 0
    for (const p of parts) {
      let start = 0
      let delay = p.delay
      for (let i = 1; i <= p.bytes.length; i++) {
        const abs = offset + i
        if (i === p.bytes.length || splits.has(abs) || abs === limit) {
          const end = Math.min(i, limit - offset)
          if (end > start) writes.push({ delay, bytes: p.bytes.slice(start, end) })
          delay = 0
          start = i
          if (abs >= limit) break
        }
      }
      if (p.bytes.length === 0 && p.delay) writes.push({ delay: p.delay, bytes: new Uint8Array() })
      offset += p.bytes.length
      if (offset >= limit) break
    }

    let controller!: ReadableStreamDefaultController<Uint8Array>
    const timers: ReturnType<typeof setTimeout>[] = []
    const settle = (state: RequestLog['state']): void => { if (entry.state === 'open') entry.state = state }
    const stream = new ReadableStream<Uint8Array>({
      start(c) { controller = c },
      // The client stopped reading. With only whitespace left (it read the terminator line) that is a normal close.
      cancel() {
        timers.forEach(clearTimeout)
        const rest = new TextDecoder().decode(concat(writes.slice(i).map((w) => w.bytes)))
        settle(rest.trim() || plan.end.kind !== 'done' ? 'aborted' : 'closed')
      },
    })
    const onAbort = (): void => {
      timers.forEach(clearTimeout)
      if (entry.state !== 'open') return
      settle('aborted')
      try { controller.error(abortError()) } catch { /* already closed */ }
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    let i = 0
    const next = (): void => {
      if (entry.state !== 'open') return
      if (i < writes.length) {
        const w = writes[i++]
        timers.push(setTimeout(() => {
          if (entry.state !== 'open') return
          if (w.bytes.length) { controller.enqueue(w.bytes); entry.bytesSent += w.bytes.length }
          next()
        }, w.delay))
        return
      }
      const kind = plan.end.kind
      if (kind === 'done' || kind === 'eof') { settle('closed'); controller.close() }
      else if (kind === 'reset') { settle('reset'); controller.error(new Error('net::ERR_CONNECTION_RESET')) }
      // hang: never closes; only the abort signal ends it.
    }
    next()
    return { ok: true, status: 200, statusText: 'OK', headers: new Headers(), text: async () => '', body: stream }
  }

  return { fetch, log }
}
