/**
 * LMSDaemonManager — what the offline screen shows for LM Studio: the model the app asked `lms load` for, the command
 * it ran, and the output of every command in one log.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EventEmitter } from 'events'

const mockSpawn = vi.fn()
const mockAxiosGet = vi.fn()

vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => mockAxiosGet(...a) } }))
vi.mock('child_process', () => ({ spawn: (...a: unknown[]) => mockSpawn(...a), execFileSync: vi.fn() }))
vi.mock('fs', () => ({ existsSync: (p: string) => p === '/usr/local/bin/lms' }))
vi.mock('../../services/SettingsStore', () => ({ readSettings: () => ({}) }))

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

beforeEach(() => vi.clearAllMocks())

describe('LMSDaemonManager — model, command and output', () => {
  it('a failed load: the model, the command, and both commands\' output in one log', async () => {
    mockAxiosGet.mockRejectedValueOnce(new Error('ECONNREFUSED')).mockResolvedValue({ status: 200 })
    mockSpawn
      .mockImplementationOnce(() => child('Starting server...\n', 0))
      .mockImplementationOnce(() => child('Error: Model not found: bogus/model\n', 1))

    const mgr = new LMSDaemonManager()
    await mgr.start('bogus/model')
    const s = mgr.getState()

    expect(s.phase).toBe('error')
    expect(s.model).toBe('bogus/model')
    expect(s.command).toBe('lms load bogus/model')
    expect(s.log).toEqual(['$ lms server start', 'Starting server...', '$ lms load bogus/model', 'Error: Model not found: bogus/model'])
    expect(s.error).toBe('lms load exited with code 1: Model not found: bogus/model')
  })

  it('no model requested: model is null and the log is fresh on each start', async () => {
    mockAxiosGet.mockResolvedValue({ status: 200 })
    const mgr = new LMSDaemonManager()
    await mgr.start()
    expect(mgr.getState()).toMatchObject({ phase: 'ready', model: null, log: [] })
  })

  it.each([
    ['server already up', [{ status: 200 }], ['$ lms load good/model']],
    ['server started first', [new Error('ECONNREFUSED'), { status: 200 }], ['$ lms server start', '$ lms load good/model']],
  ])('a successful load ends in ready (%s)', async (_n, pings, log) => {
    for (const p of pings) p instanceof Error ? mockAxiosGet.mockRejectedValueOnce(p) : mockAxiosGet.mockResolvedValueOnce(p)
    mockAxiosGet.mockResolvedValue({ status: 200 })
    mockSpawn.mockImplementation(() => child('', 0))
    const mgr = new LMSDaemonManager()
    await mgr.start('good/model')
    expect(mgr.getState()).toMatchObject({ phase: 'ready', model: 'good/model', error: null, log })
  })
})
