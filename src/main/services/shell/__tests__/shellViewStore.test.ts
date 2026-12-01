// specs/agent-shell-v3.md 3.7 (V13), Y24 data half: a worker shell call's structured view is kept in a per-run ring
// file (2 MB), written atomically, read back after a restart, removed with its chat; the bridge builds the view.
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ShellViewStore, VIEW_TEXT_CAP } from '../shellViewStore'
import { createWorkerShellBridge } from '../workerShellTools'
import type { ShellCallView } from '../../../../shared/shellView'

let base = ''
afterEach(() => { if (base) rmSync(base, { recursive: true, force: true }); base = '' })
const dir = () => (base = realpathSync(mkdtempSync(join(tmpdir(), 'di-views-'))))
const view = (callId: string, text = 'exit 0 in /work/app\nok\n'): ShellCallView => ({
  callId, toolName: 'bash', command: 'npm test', description: 'Run the tests', isolation: 'vm', exitCode: 0, durationMs: 12, startedAt: 1, text,
  reachedDisk: [{ root: '/Users/you/app', mode: 'saved', paths: [] }],
})

describe('ShellViewStore (V13)', () => {
  it('appends per run, lists in order with the agent, and survives a new instance (restart)', async () => {
    const d = dir()
    const s = new ShellViewStore(d)
    await s.append('chat1', 'run1', '1.1', view('a'))
    await s.append('chat1', 'run1', '1.2', view('b'))
    expect((await s.list('chat1', 'run1')).map((x) => [x.agentId, x.view.callId])).toEqual([['1.1', 'a'], ['1.2', 'b']])
    expect((await new ShellViewStore(d).list('chat1', 'run1')).length).toBe(2)
    expect(await s.list('chat1', 'other')).toEqual([])
    expect(readdirSync(join(d, 'chat1')).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('a ring: the file never exceeds 2 MB (oldest dropped); one view text is capped', async () => {
    const d = dir()
    const s = new ShellViewStore(d)
    for (let i = 0; i < 120; i++) await s.append('c', 'r', 'a', view(`v${i}`, 'x'.repeat(40_000)))
    const file = join(d, 'c', 'r.json')
    expect(statSync(file).size).toBeLessThanOrEqual(2 * 1024 * 1024)
    const views = await s.list('c', 'r')
    expect(views.at(-1)!.view.callId).toBe('v119')
    expect(views[0].view.callId).not.toBe('v0')
    expect(views.every((v) => v.view.text.length <= VIEW_TEXT_CAP + 80)).toBe(true)
    expect(views.at(-1)!.view.text).toContain('characters omitted')
  })

  it('ids that are not plain are refused; removeChat deletes the chat\'s views', async () => {
    const d = dir()
    const s = new ShellViewStore(d)
    await expect(s.append('../x', 'r', 'a', view('a'))).rejects.toThrow('Invalid id')
    await expect(s.list('c', '../../etc')).rejects.toThrow('Invalid id')
    await s.append('c', 'r', 'a', view('a'))
    await s.removeChat('c')
    expect(existsSync(join(d, 'c'))).toBe(false)
  })
})

describe('the worker bridge builds the view', () => {
  it('callId, tool, command, description, isolation, exit, duration, the text, reachedDisk and isError reach onView', async () => {
    const got: { ctx: { runId: string; agentId: string }; view: ShellCallView }[] = []
    const reachedDisk = [{ root: '/Users/you/app', mode: 'saved' as const, paths: [{ path: '.env', outcome: 'refused' as const, why: 'x' }] }]
    const bridge = createWorkerShellBridge({
      tools: { schemas: () => [], call: async () => ({ ok: true, isError: true, isolation: 'vm', text: 'B\nexit 3 in /work/app\nboom\n', run: { text: '', exitCode: 3, cwd: '/work/app', applied: [], refused: [], reachedDisk } }) } as never,
      authorize: () => ({ trusted: false }),
      onView: (ctx, v) => got.push({ ctx, view: v }),
    })
    await bridge.call('bash', { command: 'npm test', description: 'Run the tests' }, { chatId: 'c', runId: 'r', agentId: '1.1', role: 'Tester', model: 'm', requirePermissions: false, hitlTimeoutMs: 1000, writes: [], callId: 'call_7' })
    expect(got).toEqual([{ ctx: expect.objectContaining({ runId: 'r', agentId: '1.1' }), view: { callId: 'call_7', toolName: 'bash', command: 'npm test', description: 'Run the tests', isolation: 'vm', exitCode: 3, durationMs: expect.any(Number), startedAt: expect.any(Number), text: 'B\nexit 3 in /work/app\nboom\n', reachedDisk, isError: true } }])
  })
})

describe.skipIf(!process.env.DI_BUDGETS)('budget (DI_BUDGETS=1)', () => {
  it('a write is at most 20 ms (median of 30, on a 1.5 MB ring)', async () => {
    const s = new ShellViewStore(dir())
    for (let i = 0; i < 50; i++) await s.append('c', 'r', 'a', view(`p${i}`, 'y'.repeat(30_000)))
    const t: number[] = []
    for (let i = 0; i < 30; i++) { const t0 = performance.now(); await s.append('c', 'r', 'a', view(`q${i}`, 'z'.repeat(30_000))); t.push(performance.now() - t0) }
    const median = t.sort((a, b) => a - b)[15]
    console.log(`[budget] view store write ms: median ${median.toFixed(2)}`)
    expect(median).toBeLessThanOrEqual(20)
  })
})
