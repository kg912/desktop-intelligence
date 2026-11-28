// Frame encoders: one logical request script → the bytes each provider flavour would put on the wire.
// SSE (OpenAI-compatible: LM Studio, OpenRouter, MTPLX, NVIDIA) and Ollama /api/chat NDJSON.
import type { ProviderFlavour, RequestScript, Step } from './script'

/** One write to the response body, `delay` virtual ms after the previous one. */
export type Frame = { delay: number; text: string }

const sse = (o: unknown): string => `data: ${JSON.stringify(o)}\n\n`
const delta = (d: Record<string, unknown>): string => sse({ choices: [{ index: 0, delta: d }] })

function encodeSse(flavour: ProviderFlavour, steps: Step[]): Frame[] {
  const frames: Frame[] = []
  let thinkOpen = false // lmstudio-think: reasoning travels as <think> tags inside content
  const push = (delay: number, text: string): void => { frames.push({ delay, text }) }
  for (const s of steps) {
    if ('reasoning' in s) {
      if (flavour === 'lmstudio-think') {
        push(s.t, delta({ content: (thinkOpen ? '' : '<think>') + s.reasoning }))
        thinkOpen = true
      } else if (flavour === 'openrouter') push(s.t, delta({ reasoning: s.reasoning, reasoning_details: [{ type: 'reasoning.text', text: s.reasoning }] }))
      else push(s.t, delta({ reasoning_content: s.reasoning }))
    } else if ('content' in s) {
      const pre = thinkOpen ? '</think>' : ''
      thinkOpen = false
      push(s.t, delta({ content: pre + s.content }))
    } else if ('toolCall' in s) {
      const { index, id, name, args } = s.toolCall
      const fn: Record<string, string> = {}
      if (name !== undefined) fn.name = name
      if (args !== undefined) fn.arguments = args
      // LM Studio quirk: an empty tool_calls array rides on content frames too (T03 adds those explicitly via raw).
      push(s.t, delta({ tool_calls: [{ index, ...(id ? { id, type: 'function' } : {}), function: fn }] }))
    } else if ('usage' in s) push(s.t, sse({ choices: [], usage: s.usage }))
    else if ('finish' in s) push(s.t, sse({ choices: [{ index: 0, delta: {}, finish_reason: s.finish }] }))
    else if ('keepAlive' in s) push(s.t, ': OPENROUTER PROCESSING\n\n')
    else if ('raw' in s) push(s.t, s.raw)
    else if ('errorChunk' in s) push(s.t, sse({ error: s.errorChunk, choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] }))
  }
  return frames
}

function encodeOllama(steps: Step[], terminatorIsDone: boolean): Frame[] {
  const frames: Frame[] = []
  const msg = (m: Record<string, unknown>): string => JSON.stringify({ model: 'm', message: { role: 'assistant', content: '', ...m }, done: false }) + '\n'
  let calls = new Map<number, { name: string; args: string }>()
  let pendingDelay = 0
  let usage: { prompt_eval_count?: number; eval_count?: number } = {}
  let doneReason: string | null = 'stop'
  const flushCalls = (): void => {
    if (!calls.size) return
    const tool_calls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, v]) => {
      let args: unknown = {}
      try { args = JSON.parse(v.args || '{}') } catch { args = {} }
      return { function: { name: v.name, arguments: args } }
    })
    frames.push({ delay: pendingDelay, text: msg({ tool_calls }) })
    pendingDelay = 0
    calls = new Map()
  }
  for (const s of steps) {
    if ('toolCall' in s) {
      const cur = calls.get(s.toolCall.index) ?? { name: '', args: '' }
      calls.set(s.toolCall.index, { name: cur.name || (s.toolCall.name ?? ''), args: cur.args + (s.toolCall.args ?? '') })
      pendingDelay += s.t
      continue
    }
    flushCalls()
    if ('reasoning' in s) frames.push({ delay: s.t, text: msg({ thinking: s.reasoning }) })
    else if ('content' in s) frames.push({ delay: s.t, text: msg({ content: s.content }) })
    else if ('usage' in s) {
      usage = { prompt_eval_count: s.usage.prompt_tokens, eval_count: s.usage.completion_tokens }
      frames.push({ delay: s.t, text: '' })
    } else if ('finish' in s) {
      doneReason = s.finish === 'tool_calls' ? 'stop' : s.finish
      frames.push({ delay: s.t, text: '' })
    } else if ('keepAlive' in s) frames.push({ delay: s.t, text: '' })
    else if ('raw' in s) frames.push({ delay: s.t, text: s.raw })
    else if ('errorChunk' in s) {
      const e = s.errorChunk as { message?: string }
      frames.push({ delay: s.t, text: JSON.stringify({ error: e?.message ?? String(s.errorChunk) }) + '\n' })
    }
  }
  flushCalls()
  if (terminatorIsDone) {
    frames.push({ delay: 0, text: JSON.stringify({ model: 'm', message: { role: 'assistant', content: '' }, done: true, done_reason: doneReason, ...usage }) + '\n' })
  }
  return frames.filter((f) => f.text || f.delay)
}

/** Encode one request script. The `done` terminator's bytes ([DONE] / done:true) are part of the frames. */
export function encodeRequest(flavour: ProviderFlavour, script: RequestScript): Frame[] {
  if (script.end.kind === 'http') return []
  if (flavour === 'ollama') return encodeOllama(script.steps, script.end.kind === 'done')
  const frames = encodeSse(flavour, script.steps)
  if (script.end.kind === 'done') frames.push({ delay: 0, text: 'data: [DONE]\n\n' })
  return frames
}

/** Whether this script, read to its end, is a normal completed answer (the ground truth for the classifier). */
export function isCleanCompletion(script: RequestScript, flavour?: ProviderFlavour): boolean {
  if (script.end.kind !== 'done') return false
  let finish: string | null | undefined
  let hasError = false
  let hasTool = false
  for (const s of script.steps) {
    if ('finish' in s) finish = s.finish
    if ('errorChunk' in s) hasError = true
    if ('toolCall' in s) hasTool = true
  }
  if (flavour === 'ollama' && finish === 'tool_calls') finish = 'stop' // encodeOllama sends done_reason "stop"
  return !hasError && !hasTool && (finish === 'stop' || finish == null)
}
