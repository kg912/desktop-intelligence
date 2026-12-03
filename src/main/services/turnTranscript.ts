// H2 (specs/agent-harness-reliability.md 5.2): what an agent turn added to the conversation, as the model saw it, so the
// next turn can replay it. Pure: no I/O.
import type { WireMessage } from '../../shared/types'
import { chatStub, isChatStub } from './contextPolicy'

/** Per message, at most this many characters of transcript are kept; the oldest results are stubbed past it. */
export const TRANSCRIPT_MAX_CHARS = 400_000
export const NOT_RUN = '[not run: the turn ended before this call ran]'

type Loose = { role: string; content?: unknown; tool_calls?: WireMessage['tool_calls']; tool_call_id?: string }

/** Text of a message's content; image parts become a placeholder with their size (no image data in a transcript). */
function textOf(content: unknown): string | null {
  if (content === null || content === undefined) return null
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return JSON.stringify(content)
  return content.map((p: { type?: string; text?: string; image_url?: { url?: string } }) =>
    p.type === 'text' ? p.text ?? '' : p.type === 'image_url' ? `[image, ${p.image_url?.url?.length ?? 0} characters of data]` : '').join('\n')
}

/**
 * The turn's assistant tool-call messages (real arguments) and tool results (as first sent, before any compaction
 * stub), then the final text. Every call gets a result: one the turn never ran says so. Reasoning is never included.
 */
export function turnTranscript(messages: Loose[], start: number, sentResults: Map<string, string>, finalText: string): WireMessage[] {
  const out: WireMessage[] = []
  let open: string[] = []
  const close = (): void => {
    for (const id of open) out.push({ role: 'tool', tool_call_id: id, content: NOT_RUN })
    open = []
  }
  for (const m of messages.slice(start)) {
    if (m.role === 'tool' && m.tool_call_id) {
      const text = textOf(m.content) ?? ''
      out.push({ role: 'tool', tool_call_id: m.tool_call_id, content: isChatStub(text) ? sentResults.get(m.tool_call_id) ?? text : text })
      open = open.filter((id) => id !== m.tool_call_id)
      continue
    }
    close()
    if (m.role === 'assistant' && m.tool_calls?.length) {
      out.push({ role: 'assistant', content: textOf(m.content) as string, tool_calls: m.tool_calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.function.name, arguments: c.function.arguments } })) })
      open = m.tool_calls.map((c) => c.id)
    }
  }
  close()
  if (finalText.trim()) out.push({ role: 'assistant', content: finalText })
  // Cap: stub the oldest results until the whole transcript fits.
  const names = new Map(out.flatMap((m) => m.tool_calls ?? []).map((c) => [c.id, c.function]))
  let size = JSON.stringify(out).length
  for (const m of out) {
    if (size <= TRANSCRIPT_MAX_CHARS) break
    if (m.role !== 'tool' || isChatStub(m.content)) continue
    const fn = names.get(m.tool_call_id ?? '')
    const stub = chatStub(fn?.name ?? 'tool', fn?.arguments ?? '{}', m.content.length)
    size -= JSON.stringify(m.content).length - JSON.stringify(stub).length
    m.content = stub
  }
  return out
}
