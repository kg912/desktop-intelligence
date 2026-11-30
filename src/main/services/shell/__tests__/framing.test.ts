// specs/agent-shell-and-parity.md 3.2B "Framing protocol", X6, X7, X10 at the pure level (no process).
import { describe, it, expect } from 'vitest'
import { frameCommand, FrameParser, OutputCap, capOutput, newNonce } from '../framing'

const N = 'ab'.repeat(16)

describe('frameCommand', () => {
  it('wraps the command as typed, merges stderr, reads /dev/null, and prints the frame with the builtin printf', () => {
    expect(frameCommand('echo "a;b" $(x) `y`', N)).toBe(
      `{ echo "a;b" $(x) \`y\`\n} 2>&1 </dev/null\n__rc=$?; builtin printf '\\n${N}:%s:%s\\n' "$__rc" "$PWD"\n`
    )
  })

  it('refuses a nonce that is not 32 lower-case hex characters (it is printed inside single quotes)', () => {
    expect(() => frameCommand('true', "x'; rm -rf /; '")).toThrow('bad nonce')
    expect(() => frameCommand('true', 'AB'.repeat(16))).toThrow('bad nonce')
  })

  it('newNonce: 16 random bytes as hex', () => {
    expect(newNonce(() => Buffer.alloc(16, 0xab))).toBe(N)
    expect(newNonce()).toMatch(/^[0-9a-f]{32}$/)
    expect(newNonce()).not.toBe(newNonce())
  })
})

function parseAll(chunks: string[], nonce = N) {
  const p = new FrameParser(nonce)
  let out = ''
  let frame: { exitCode: number; cwd: string } | null = null
  for (const c of chunks) {
    const r = p.push(c)
    out += r.output
    if (r.frame) frame = r.frame
  }
  return { out, frame }
}

describe('FrameParser', () => {
  it('returns the output before the frame (without the frame line and its leading newline), exit code and cwd', () => {
    expect(parseAll([`out\nerr\n\n${N}:3:/work/app\n`])).toEqual({ out: 'out\nerr\n', frame: { exitCode: 3, cwd: '/work/app' } })
  })

  it('output with no trailing newline', () => {
    expect(parseAll([`no-newline\n${N}:0:/w\n`])).toEqual({ out: 'no-newline', frame: { exitCode: 0, cwd: '/w' } })
  })

  it('a frame split at every byte offset parses the same, and no prefix of the frame is ever streamed', () => {
    const whole = `line1\nline2 ${N.slice(0, 7)}\n\n${N}:17:/a b/c\n`
    for (let i = 0; i <= whole.length; i++) {
      for (let j = i; j <= whole.length; j += 5) {
        const p = new FrameParser(N)
        const parts = [whole.slice(0, i), whole.slice(i, j), whole.slice(j)]
        let streamed = ''
        let frame: { exitCode: number; cwd: string } | null = null
        for (const part of parts) {
          const r = p.push(part)
          streamed += r.output
          expect(streamed.includes(`\n${N.slice(0, 3)}`) && !`line1\nline2 ${N.slice(0, 7)}\n`.includes(streamed)).toBe(false)
          if (r.frame) frame = r.frame
        }
        expect([i, j, streamed, frame]).toEqual([i, j, `line1\nline2 ${N.slice(0, 7)}\n`, { exitCode: 17, cwd: '/a b/c' }])
      }
    }
  })

  it('X7: fake sentinels, stale nonces and nonce-looking lines are output, not frames', () => {
    const stale = 'c'.repeat(32)
    const text = `${stale}:0:/stale\n${'0'.repeat(32)}:7:/fake\n${N.slice(0, 31)}:1:/near\n${N}x:1:/glued\n:${N}:2:/colon\ndone\n`
    expect(parseAll([text, `\n${N}:0:/real\n`])).toEqual({ out: text, frame: { exitCode: 0, cwd: '/real' } })
  })

  it('the real nonce at the start of a line without the leading newline is output (the frame always has one)', () => {
    expect(parseAll([`${N}:9:/x\n`]).frame).toBe(null)
  })

  it('a frame line with a non-numeric code is not a frame', () => {
    expect(parseAll([`x\n${N}:abc:/x\n`]).frame).toBe(null)
  })

  it('waits for the end of the frame line before reporting it', () => {
    const p = new FrameParser(N)
    expect(p.push(`a\n${N}:0:/par`)).toEqual({ output: 'a', frame: null })
    expect(p.push('tial')).toEqual({ output: '', frame: null })
    expect(p.push('\n')).toEqual({ output: '', frame: { exitCode: 0, cwd: '/partial' } })
  })

  it('refuses a bad nonce like frameCommand does', () => {
    expect(() => new FrameParser('nope')).toThrow('bad nonce')
  })

  it('pending() is what is held back (a possible frame prefix), for a shell that dies mid-frame', () => {
    const p = new FrameParser(N)
    p.push(`a\n${N.slice(0, 5)}`)
    expect(p.pending()).toBe(`\n${N.slice(0, 5)}`)
  })
})

describe('OutputCap and capOutput (3.1, X10)', () => {
  it('keeps the first and last 8,000 characters of output over 30,000', () => {
    expect(capOutput('x'.repeat(30_000), 30_000)).toBe('x'.repeat(30_000))
    const big = 'h'.repeat(10_000) + 't'.repeat(25_000)
    expect(capOutput(big, 30_000)).toBe('h'.repeat(8000) + '\n[... 19000 characters omitted ...]\n' + 't'.repeat(8000))
  })

  it('scales to a lower provider limit (Ollama 12,000)', () => {
    const out = capOutput('a'.repeat(50_000), 12_000)
    expect(out).toBe('a'.repeat(5900) + '\n[... 38200 characters omitted ...]\n' + 'a'.repeat(5900))
    expect(out.length).toBeLessThanOrEqual(12_000)
  })

  it('streaming: the same result from many chunks, holding only head and tail', () => {
    const c = new OutputCap(30_000)
    for (let i = 0; i < 1000; i++) c.add(String(i % 10).repeat(10_000))
    expect(c.total).toBe(10_000_000)
    const r = c.result()
    expect(r.length).toBe(16_000 + '\n[... 9984000 characters omitted ...]\n'.length)
    expect(r.startsWith('0'.repeat(8000))).toBe(true)
    expect(r.endsWith('9'.repeat(8000))).toBe(true)
    expect(c.heldLength).toBeLessThanOrEqual(30_000 + 10_000)
  })

  it('small chunks after the limit was passed keep an exact tail', () => {
    const c = new OutputCap(12_000)
    c.add('a'.repeat(12_000))
    c.add('b')
    for (let i = 0; i < 6000; i++) c.add(String(i % 10))
    expect(c.total).toBe(18_001)
    const tail = Array.from({ length: 6000 }, (_, i) => String(i % 10)).join('').slice(-5900)
    expect(c.result()).toBe('a'.repeat(5900) + '\n[... 6201 characters omitted ...]\n' + tail)
  })

  it('under the limit the chunks join exactly', () => {
    const c = new OutputCap(30_000)
    c.add('ab')
    c.add('')
    c.add('cd')
    expect(c.result()).toBe('abcd')
  })
})
