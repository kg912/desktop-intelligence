// Line-buffered parser for `log stream --style compact` sandbox violations (macOS). Pure: no child processes.
//
// Replaces @anthropic-ai/sandbox-runtime 0.0.65's own monitor, which (read in macos-sandbox-utils.js, then verified with
// a raw capture) handles each stdout CHUNK with lines.find(): it reports only the first violation in a chunk and loses
// a line split across two chunks. `log stream` batches events, so a process launch's default
// `sysctl-read kern.iossupportversion` and the real denial right after it arrive in one chunk and the real one is
// dropped — the "fresh spawn loses the explicit denial" quirk in SrtBackend's header, and the full-suite flake of the
// PythonWorkerService violation test (more batching under load).
//
// Each event is two lines: "<ts> E kernel[…] (Sandbox) Sandbox: <proc>(<pid>) deny(<n>) <op> <target>" and then
// "CMD64_<base64 of the first 100 chars of the command>_END_<session suffix>".

export interface ParsedViolation { line: string; command?: string }

/** Violations srt itself always filters out as noise. */
const NOISY = ['mDNSResponder', 'mach-lookup com.apple.diagnosticd', 'mach-lookup com.apple.analyticsd']

/** srt truncates the command it encodes into the log tag to this many characters. */
export const LOG_TAG_COMMAND_CHARS = 100

/** The session suffix srt appends to every log tag, read from a wrapped command (srt keeps it module-private). */
export function sessionSuffixOf(wrappedCommand: string): string | null {
  return /CMD64_[A-Za-z0-9+/=]*_END_(_[a-z0-9]+_SBX)/.exec(wrappedCommand)?.[1] ?? null
}

export function createViolationParser(emit: (v: ParsedViolation) => void): { push(chunk: string): void; flush(): void } {
  let buf = ''
  let pending: string | null = null
  const out = (line: string, command?: string): void => {
    if (!NOISY.some((n) => line.includes(n))) emit(command === undefined ? { line } : { line, command })
  }
  const handle = (raw: string): void => {
    const cmd = /^CMD64_(.*?)_END_/.exec(raw)
    if (cmd && pending !== null) {
      out(pending, Buffer.from(cmd[1], 'base64').toString('utf8'))
      pending = null
      return
    }
    if (pending !== null) { out(pending); pending = null }
    const m = /Sandbox:\s+(.+)$/.exec(raw)
    if (m && /\bdeny\b/.test(m[1])) pending = m[1]
  }
  return {
    push(chunk: string): void {
      buf += chunk
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const l of lines) handle(l)
    },
    flush(): void {
      if (buf) { handle(buf); buf = '' }
      if (pending !== null) { out(pending); pending = null }
    },
  }
}
