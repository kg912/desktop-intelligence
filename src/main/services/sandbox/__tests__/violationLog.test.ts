// The line-buffered `log stream` parser that replaces srt's monitor (see violationLog.ts for the bug it fixes).
import { describe, it, expect } from 'vitest'
import { createViolationParser, sessionSuffixOf, type ParsedViolation } from '../violationLog'

const b64 = (s: string): string => Buffer.from(s).toString('base64')
const tag = (cmd: string): string => `CMD64_${b64(cmd)}_END__nvmhhg68m_SBX`
// Shape of a real capture (2026-11-21): two launches' sysctl-read and the real denial, all in ONE stdout chunk.
const CHUNK = [
  'Timestamp               Ty Process[PID:TID]',
  '2026-11-21 15:22:10.825 E  kernel[0:44c010] (Sandbox) Sandbox: bash(73424) deny(1) sysctl-read kern.iossupportversion',
  tag('cat ~/.gitconfig'),
  '2026-11-21 15:22:10.832 E  kernel[0:44c012] (Sandbox) Sandbox: cat(73425) deny(1) sysctl-read kern.iossupportversion',
  tag('cat ~/.gitconfig'),
  '2026-11-21 15:22:10.832 E  kernel[0:44c012] (Sandbox) Sandbox: cat(73425) deny(1) file-read-data /Users/u/.gitconfig',
  tag('cat ~/.gitconfig'),
  '',
].join('\n')

const collect = (): { out: ParsedViolation[]; p: ReturnType<typeof createViolationParser> } => {
  const out: ParsedViolation[] = []
  return { out, p: createViolationParser((v) => out.push(v)) }
}

describe('createViolationParser', () => {
  it('reports EVERY violation in a chunk, each with its command (srt reported only the first)', () => {
    const { out, p } = collect()
    p.push(CHUNK)
    expect(out.map((v) => v.line)).toEqual([
      'bash(73424) deny(1) sysctl-read kern.iossupportversion',
      'cat(73425) deny(1) sysctl-read kern.iossupportversion',
      'cat(73425) deny(1) file-read-data /Users/u/.gitconfig',
    ])
    expect(out.every((v) => v.command === 'cat ~/.gitconfig')).toBe(true)
  })

  it('a line split across chunks is joined, byte by byte', () => {
    const { out, p } = collect()
    for (const ch of CHUNK) p.push(ch)
    expect(out).toHaveLength(3)
    expect(out[2]).toEqual({ line: 'cat(73425) deny(1) file-read-data /Users/u/.gitconfig', command: 'cat ~/.gitconfig' })
  })

  it('a violation without its tag line is still reported (on the next line or at flush); noise is dropped', () => {
    const { out, p } = collect()
    p.push('x (Sandbox) Sandbox: a(1) deny(1) file-read-data /p\nx (Sandbox) Sandbox: b(2) deny(1) mach-lookup com.apple.diagnosticd\n')
    p.push('x (Sandbox) Sandbox: c(3) deny(1) network-outbound 1.2.3.4:443')
    p.flush()
    expect(out).toEqual([{ line: 'a(1) deny(1) file-read-data /p' }, { line: 'c(3) deny(1) network-outbound 1.2.3.4:443' }])
  })

  it('reads the session suffix out of a wrapped command', () => {
    expect(sessionSuffixOf(`env sandbox-exec -p '(deny file-read* (with message "${tag('true')}"))' bash -c true`)).toBe('_nvmhhg68m_SBX')
    expect(sessionSuffixOf('bash -c true')).toBeNull()
  })
})
