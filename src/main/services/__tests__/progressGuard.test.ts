// H7 (specs/agent-harness-reliability.md 5.5): the repeat guard and the no-progress detector for agent turns.
// Its twin is the sidecar's (resources/python/test_progress_guard.py): same constants, same line.
import { describe, it, expect } from 'vitest'
import { NO_PROGRESS_LINE, NO_PROGRESS_NOTE_AFTER, NO_PROGRESS_STOP_AFTER, RepeatMemory, nextIdle, roundIsNew } from '../progressGuard'

describe('repeat memory', () => {
  it('refuses the third identical call; a successful write clears it; shell and job tools are never refused', () => {
    const m = new RepeatMemory()
    expect(m.refuse('fs_read', '{"path":"a"}')).toBe(false)
    expect(m.refuse('fs_read', '{"path":"a"}')).toBe(false)
    expect(m.refuse('fs_read', '{"path":"a"}')).toBe(true)
    m.clear()
    expect(m.refuse('fs_read', '{"path":"a"}')).toBe(false)
    for (const t of ['bash', 'bash_output', 'bash_kill', 'pty_start', 'pty_write', 'pty_read', 'pty_close'])
      for (let i = 0; i < 5; i++) expect(m.refuse(t, '{"command":"ls"}')).toBe(false)
  })
})

describe('no progress', () => {
  it('a round is new unless every result is byte-identical to one already shown, or refused, and nothing was written', () => {
    expect(roundIsNew(['A', 'B'], [{ text: 'A' }], false)).toBe(false)
    expect(roundIsNew(['A', 'B'], [{ text: 'A' }, { text: 'C' }], false)).toBe(true)
    expect(roundIsNew(['A'], [{ text: 'A' }], true)).toBe(true)
    expect(roundIsNew(['A'], [{ text: 'A ' }], false)).toBe(true) // exact comparison only
    expect(roundIsNew([], [{ text: 'You already called x', stale: true }], false)).toBe(false)
  })

  it('3 idle rounds append the line once; 3 more pause', () => {
    let idle = 0
    const actions: string[] = []
    for (let i = 0; i < NO_PROGRESS_STOP_AFTER; i++) { const n = nextIdle(idle, false); idle = n.idle; actions.push(n.action) }
    expect(actions).toEqual(['none', 'none', 'note', 'none', 'none', 'pause'])
    expect(nextIdle(2, true)).toEqual({ idle: 0, action: 'none' })
    expect(NO_PROGRESS_NOTE_AFTER).toBe(3)
    expect(NO_PROGRESS_LINE).toMatch(/^\[no progress: /)
  })
})
