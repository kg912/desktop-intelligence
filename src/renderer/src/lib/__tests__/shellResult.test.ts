// U22 (spec 3.9 v2, mockup screen 6): the chat's bash block reads the tool result the model got.
import { describe, it, expect } from 'vitest'
import { parseShellResult, collapseOutput, isShellTool } from '../shellResult'

describe('parseShellResult', () => {
  it('status line, output, and the applied / refused / not-applied lines at the end', () => {
    const t = '[shell restarted; variables were reset]\nexit 1 in /work/app\n FAIL a\n Tests 1 failed\n[applied to /Users/x/app: 0 created, 1 modified, 0 deleted]\n[refused: .git/config (git configuration, hooks and Claude Code settings are never applied)]\n'
    expect(parseShellResult(t)).toEqual({
      status: { kind: 'exit', code: 1, cwd: '/work/app' }, notes: ['[shell restarted; variables were reset]'],
      output: ' FAIL a\n Tests 1 failed', applied: ['applied to /Users/x/app: 0 created, 1 modified, 0 deleted'],
      refused: ['refused: .git/config (git configuration, hooks and Claude Code settings are never applied)'], notApplied: [],
    })
  })
  it('timeouts, cancels, jobs, terminals and refusals before running', () => {
    expect(parseShellResult('Timed out after 120 s; the shell was reset (working folder and variables are lost). Run shorter commands or raise timeout_ms.\npartial\n').status).toEqual({ kind: 'timeout' })
    expect(parseShellResult('Cancelled.\n').status).toEqual({ kind: 'cancelled' })
    expect(parseShellResult('Started job j2 (dev server). Read its output with bash_output { "job_id": "j2" }; stop it with bash_kill.\n').status).toEqual({ kind: 'job', id: 'j2' })
    expect(parseShellResult('Started terminal t1 (REPL). Type with pty_write { "pty_id": "t1", "input": "..." } and read with pty_read.\n').status).toEqual({ kind: 'terminal', id: 't1' })
    expect(parseShellResult('Denied by your rule "git push *". Do not retry this command.').status).toEqual({ kind: 'refused', reason: 'Denied by your rule "git push *". Do not retry this command.' })
  })
})

describe('collapseOutput', () => {
  it('keeps the first and last lines and counts the rest; short output stays whole', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n')
    expect(collapseOutput(lines, 2, 3)).toEqual({ head: 'l0\nl1', hidden: 15, tail: 'l17\nl18\nl19' })
    expect(collapseOutput('a\nb', 2, 3)).toEqual({ head: 'a\nb', hidden: 0, tail: '' })
  })
})

describe('isShellTool', () => {
  it('bash and the job and terminal tools; nothing else', () => {
    expect(['bash', 'bash_output', 'bash_kill', 'pty_start', 'pty_read', 'pty_write', 'pty_close'].every(isShellTool)).toBe(true)
    expect([undefined, 'fs_read', 'bash_request_network_x', 'mcp__bash'].some(isShellTool)).toBe(false)
  })
})
