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

// ---- specs/agent-shell-v3.md 3.8 (V10), Y19, Y20, Y23 logic: the shell block's view model ----
import { shellBlockModel, capLines, groupShellBlocks, groupLabel, COMMAND_LINES, OUTPUT_LINES } from '../shellResult'

describe('shellBlockModel (v3)', () => {
  const base = { toolName: 'bash', args: { command: 'npm test\n  --silent', description: 'Run the tests' }, isolation: 'vm' as const, startedAt: 1000, endedAt: 2234 }
  it('done: title, one-line preview, full command, chip exit N · time, no edge', () => {
    const m = shellBlockModel({ ...base, phase: 'done', text: 'exit 0 in /work/app\nPASS\n' })
    expect([m.title, m.preview, m.command, m.state, m.chip, m.edge, m.output, m.cwd]).toEqual(['Run the tests', 'npm test --silent', 'npm test\n  --silent', 'done', { text: 'exit 0 · 1.2 s', tone: 'ok' }, null, 'PASS', '/work/app'])
  })
  it('exact chips and edges per state (Y19)', () => {
    const chip = (o: Partial<Parameters<typeof shellBlockModel>[0]>) => { const m = shellBlockModel({ ...base, phase: 'done', text: '', ...o }); return [m.state, m.chip.text, m.chip.tone, m.edge] }
    expect(chip({ text: 'exit 2 in /work/app\nboom\n' })).toEqual(['failed', 'exit 2 · 1.2 s', 'err', 'red'])
    expect(chip({ phase: 'running', text: '' })).toEqual(['running', 'running', 'run', null])
    expect(chip({ text: 'Started job j2 (Dev). Read its output with bash_output { "job_id": "j2" }; stop it with bash_kill.\n' })).toEqual(['job', 'running · job 2', 'run', null])
    expect(chip({ phase: 'error', error: 'Invalid package', text: '' })).toEqual(['failed', 'failed', 'err', 'red'])
    expect(chip({ text: 'Timed out after 1 s; the shell was reset (working folder and variables are lost). Run shorter commands or raise timeout_ms.\n' })).toEqual(['failed', 'failed', 'err', 'red'])
    expect(chip({ text: '[Nothing was written to your folder: /Users/you/p is read-only. 1 file changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]\nexit 0 in /work/p\n' })).toEqual(['not-saved', 'changes not applied', 'amber', 'amber'])
    expect(chip({ isError: true, text: '[1 change was NOT saved to your folder: /Users/you/p/.env (x). Fix the cause or use fs_edit.]\nexit 0 in /work/p\n' })).toEqual(['not-saved', 'changes not applied', 'amber', 'amber'])
    expect(chip({ text: 'Denied by your rule "rm *". Do not retry this command.' })).toEqual(['not-run', 'not run', 'amber', 'amber'])
    expect(chip({ text: 'Cancelled.\n' })).toEqual(['cancelled', 'cancelled', 'muted', null])
  })
  it('banner lines are separate from the other notes; the output never contains the command; bracket lines kept', () => {
    const m = shellBlockModel({ ...base, phase: 'done', text: '[git ran on the sandbox copy; your repository is unchanged. Commits are made with git_commit.]\n[/work/app: files read and edit | shell changes are saved here]\nexit 0 in /work/app\nout\n[applied to /Users/you/app: 1 created, 0 modified, 0 deleted]\n' })
    expect(m.banner).toEqual(['[git ran on the sandbox copy; your repository is unchanged. Commits are made with git_commit.]'])
    expect(m.notes).toEqual(['[/work/app: files read and edit | shell changes are saved here]'])
    expect(m.output).toBe('out')
    expect(m.output).not.toContain('npm test')
    expect(m.bracket.applied).toEqual(['applied to /Users/you/app: 1 created, 0 modified, 0 deleted'])
  })
  it('a worker view gives the same model (exit, duration, reachedDisk from the view)', () => {
    const m = shellBlockModel({ toolName: 'bash', args: { command: 'ls', description: 'List' }, phase: 'done', text: 'exit 0 in /work/a\nx\n', isolation: 'seatbelt', durationMs: 300, reachedDisk: [{ root: '/r', mode: 'direct', paths: [] }] })
    expect([m.chip.text, m.isolation, m.reachedDisk]).toEqual(['exit 0 · 0.3 s', 'seatbelt', [{ root: '/r', mode: 'direct', paths: [] }]])
  })
})

describe('caps (Y20)', () => {
  it('command about 6 lines, output about 12; the rest is counted', () => {
    expect([COMMAND_LINES, OUTPUT_LINES]).toEqual([6, 12])
    expect(capLines('a\nb', 6)).toEqual({ shown: 'a\nb', more: 0 })
    const long = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n')
    expect(capLines(long, 12)).toEqual({ shown: Array.from({ length: 12 }, (_, i) => `l${i}`).join('\n'), more: 8 })
  })
})

describe('groups (Y23 logic)', () => {
  const ok = (ms: number) => ({ ok: true, ms })
  const model = (x: { ok: boolean; ms: number; running?: boolean }) => shellBlockModel({ toolName: 'bash', args: { command: 'c', description: 'd' }, phase: x.running ? 'running' : 'done', text: x.ok ? 'exit 0 in /w\n' : 'exit 1 in /w\n', durationMs: x.ms })
  it('2 or more consecutive successful, finished commands group; a failed or running one breaks the group and stays single', () => {
    const items = [ok(200), ok(300), { ok: false, ms: 100 }, ok(100), ok(100), ok(100), { ok: true, ms: 1, running: true }, ok(5)]
    const segs = groupShellBlocks(items, (x) => model(x))
    expect(segs.map((s) => (s.kind === 'group' ? `g${s.items.length}:${s.totalMs}` : 'i'))).toEqual(['g2:500', 'i', 'g3:300', 'i', 'i'])
    expect(groupShellBlocks([1, 'text', 2] as unknown[], (x) => (typeof x === 'number' ? model(ok(10)) : null)).map((s) => s.kind)).toEqual(['item', 'item', 'item'])
  })
  it('label', () => {
    expect(groupLabel(3, 700)).toBe('Ran 3 commands · 0.7 s total')
  })
})
