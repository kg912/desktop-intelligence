// Nonce framing for the persistent agent shell (specs/agent-shell-and-parity.md 3.2B "Framing protocol", 3.2.5).
// Pure: no process, no backend. Model text only ever travels on the shell's stdin, inside frameCommand's braces;
// the shell — not this quoting — is inside the sandbox, which is the boundary.
//
// Per call a fresh 16-byte nonce is printed after the command as one line "\n<nonce>:<exit code>:<cwd>\n".
// The model never sees the nonce before its call returns, so its output cannot contain the real frame by intent;
// the parser still anchors on the full line (leading newline, exact nonce, numeric code) so stale nonces and fake
// sentinels in output are just output (X7).

import { randomBytes } from 'crypto'

const NONCE = /^[0-9a-f]{32}$/

export const newNonce = (rand: (n: number) => Buffer = randomBytes): string => rand(16).toString('hex')

/**
 * The text written to the shell's stdin for one command. `builtin printf`, so a command that defines a printf
 * function cannot break its own frame. stdin of the command is /dev/null (foreground commands must terminate).
 */
export function frameCommand(command: string, nonce: string): string {
  if (!NONCE.test(nonce)) throw new Error('bad nonce')
  return `{ ${command}\n} 2>&1 </dev/null\n__rc=$?; builtin printf '\\n${nonce}:%s:%s\\n' "$__rc" "$PWD"\n`
}

export interface Frame { exitCode: number; cwd: string }

/** Streams a command's output and finds its frame. Never emits text that could still turn out to be the frame. */
export class FrameParser {
  private buf = ''
  private readonly marker: string

  constructor(nonce: string) {
    if (!NONCE.test(nonce)) throw new Error('bad nonce')
    this.marker = `\n${nonce}:`
  }

  push(chunk: string): { output: string; frame: Frame | null } {
    this.buf += chunk
    let from = 0
    for (;;) {
      const at = this.buf.indexOf(this.marker, from)
      if (at < 0) break
      const end = this.buf.indexOf('\n', at + this.marker.length)
      if (end < 0) {
        // The frame line has started but not ended: emit what precedes it, hold the rest.
        const output = this.buf.slice(0, at)
        this.buf = this.buf.slice(at)
        return { output, frame: null }
      }
      const m = /^(\d+):(.*)$/.exec(this.buf.slice(at + this.marker.length, end))
      if (m) {
        const output = this.buf.slice(0, at)
        this.buf = ''
        return { output, frame: { exitCode: Number(m[1]), cwd: m[2] } }
      }
      from = at + 1
    }
    // Hold back the longest tail that is a prefix of the marker.
    let hold = 0
    for (let k = Math.min(this.buf.length, this.marker.length - 1); k > 0; k--) {
      if (this.marker.startsWith(this.buf.slice(-k))) { hold = k; break }
    }
    const output = this.buf.slice(0, this.buf.length - hold)
    this.buf = this.buf.slice(this.buf.length - hold)
    return { output, frame: null }
  }

  /** Text held back as a possible frame prefix (reported as output when the shell dies). */
  pending(): string {
    return this.buf
  }
}

/**
 * The tool-result cap (3.1): under `limit` the output is returned whole; over it, the first and last
 * min(8,000, (limit - 200) / 2) characters with a visible omission note. Holds only the head and tail while
 * streaming, so 10 MB of output costs a few tens of KB.
 */
export class OutputCap {
  total = 0
  private full: string | null = ''
  private head = ''
  private tail = ''
  private readonly keep: number

  constructor(private readonly limit: number) {
    this.keep = Math.min(8000, Math.floor((limit - 200) / 2))
  }

  add(chunk: string): void {
    if (!chunk) return
    this.total += chunk.length
    if (this.full !== null) {
      if (this.total <= this.limit) { this.full += chunk; return }
      const joined = this.full + chunk
      this.head = joined.slice(0, this.keep)
      this.tail = joined.slice(-this.keep)
      this.full = null
      return
    }
    this.tail = (chunk.length >= this.keep ? chunk : this.tail + chunk).slice(-this.keep)
  }

  get heldLength(): number {
    return this.full !== null ? this.full.length : this.head.length + this.tail.length
  }

  result(): string {
    if (this.full !== null) return this.full
    return `${this.head}\n[... ${this.total - 2 * this.keep} characters omitted ...]\n${this.tail}`
  }
}

export function capOutput(text: string, limit: number): string {
  const c = new OutputCap(limit)
  c.add(text)
  return c.result()
}
