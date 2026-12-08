/**
 * LMSDaemonManager — what the offline screen shows for LM Studio: the model the app asked to load, the command it ran,
 * and the output of every command in one log. The load itself goes through LMSModelLoader (specs/lms-load-controls.md
 * 4), whose progress feeds the daemon state.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EventEmitter } from 'events'

const mockSpawn = vi.fn()
const mockAxiosGet = vi.fn()

vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => mockAxiosGet(...a) } }))
vi.mock('child_process', () => ({ spawn: (...a: unknown[]) => mockSpawn(...a), execFileSync: vi.fn() }))
vi.mock('fs', () => ({ existsSync: (p: string) => p === '/usr/local/bin/lms' }))
vi.mock('../../services/SettingsStore', () => ({ readSettings: () => ({}) }))
const mockLoad = vi.fn()
vi.mock('../../services/lms', () => ({ lmsRuntime: { load: (...a: unknown[]) => mockLoad(...a) } }))

import { LMSDaemonManager } from '../LMSDaemonManager'

/** A fake `lms <cmd>` that prints `out` and exits with `code`. */
function child(out: string, code: number) {
  const c = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn(), killed: false })
  queueMicrotask(() => {
    if (out) c.stderr.emit('data', Buffer.from(out))
    c.emit('close', code)
  })
  return c
}

beforeEach(() => {
  vi.clearAllMocks()
  mockLoad.mockImplementation(async (o: { onProgress?: (p: number) => void }) => { o.onProgress?.(0.5); return { ok: true } })
})

describe('LMSDaemonManager — model, command and output', () => {
  it('a failed load: the model, the command, and both commands\' output in one log', async () => {
    mockAxiosGet.mockRejectedValueOnce(new Error('ECONNREFUSED')).mockResolvedValue({ status: 200 })
    mockSpawn.mockImplementationOnce(() => child('Starting server...\n', 0))
    mockLoad.mockResolvedValueOnce({ ok: false, error: 'Model not found: bogus/model' })

    const mgr = new LMSDaemonManager()
    await mgr.start('bogus/model')
    const s = mgr.getState()

    expect(s.phase).toBe('error')
    expect(s.model).toBe('bogus/model')
    expect(s.command).toBe('load bogus/model (LM Studio SDK)')
    expect(s.log).toEqual(['$ lms server start', 'Starting server...', '$ load bogus/model (LM Studio SDK)', 'Error: Model not found: bogus/model'])
    expect(s.error).toBe('Model load failed: Model not found: bogus/model')
  })

  it('no model requested: model is null and the log is fresh on each start', async () => {
    mockAxiosGet.mockResolvedValue({ status: 200 })
    const mgr = new LMSDaemonManager()
    await mgr.start()
    expect(mgr.getState()).toMatchObject({ phase: 'ready', model: null, log: [] })
  })

  it.each([
    ['server already up', [{ status: 200 }], ['$ load good/model (LM Studio SDK)']],
    ['server started first', [new Error('ECONNREFUSED'), { status: 200 }], ['$ lms server start', '$ load good/model (LM Studio SDK)']],
  ])('a successful load ends in ready (%s)', async (_n, pings, log) => {
    for (const p of pings) p instanceof Error ? mockAxiosGet.mockRejectedValueOnce(p) : mockAxiosGet.mockResolvedValueOnce(p)
    mockAxiosGet.mockResolvedValue({ status: 200 })
    mockSpawn.mockImplementation(() => child('', 0))
    const mgr = new LMSDaemonManager()
    await mgr.start('good/model')
    expect(mgr.getState()).toMatchObject({ phase: 'ready', model: 'good/model', error: null, log, progress: null })
    expect(mockSpawn.mock.calls.some((c) => (c[1] as string[])[0] === 'load')).toBe(false)
  })

  it('load progress feeds the daemon state', async () => {
    mockAxiosGet.mockResolvedValue({ status: 200 })
    const seen: Array<number | null | undefined> = []
    const mgr = new LMSDaemonManager()
    mgr.on('stateChange', (s) => seen.push(s.progress))
    mockLoad.mockImplementationOnce(async (o: { onProgress?: (p: number) => void }) => { o.onProgress?.(0.62); await new Promise((r) => setTimeout(r, 300)); return { ok: true } })
    await mgr.start('good/model')
    expect(seen).toContain(0.62)
  })
})

describe('LMSDaemonManager.ensureServer — a load found the server unreachable', () => {
  it('server down: runs lms server start, waits for it, ends ready', async () => {
    mockAxiosGet.mockRejectedValueOnce(new Error('ECONNREFUSED')).mockResolvedValue({ status: 200 })
    mockSpawn.mockImplementationOnce(() => child('Success! Server is now running on port 1234\n', 0))
    const mgr = new LMSDaemonManager()
    await mgr.ensureServer()
    expect(mockSpawn).toHaveBeenCalledWith('/usr/local/bin/lms', ['server', 'start'], expect.anything())
    expect(mgr.getState().phase).toBe('ready')
  })

  it('server up: runs nothing', async () => {
    mockAxiosGet.mockResolvedValue({ status: 200 })
    await new LMSDaemonManager().ensureServer()
    expect(mockSpawn).not.toHaveBeenCalled()
  })

  it('server start fails: throws, and the daemon shows the error', async () => {
    mockAxiosGet.mockRejectedValue(new Error('ECONNREFUSED'))
    mockSpawn.mockImplementationOnce(() => child('Error: cannot start\n', 1))
    const mgr = new LMSDaemonManager()
    await expect(mgr.ensureServer()).rejects.toThrow(/lms server exited with code 1/)
    expect(mgr.getState().phase).toBe('error')
  })
})
