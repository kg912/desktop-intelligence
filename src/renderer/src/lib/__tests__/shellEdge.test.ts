// The shell block's left edge (specs/designs/shell-edge-colours.html, option B): every state x nested.
import { describe, it, expect } from 'vitest'
import { shellBlockModel, shellEdge } from '../shellResult'

const base = { toolName: 'bash', args: { command: 'npm test' } }
const models = {
  running: shellBlockModel({ ...base, phase: 'running', text: '' }),
  ok: shellBlockModel({ ...base, phase: 'done', text: 'exit 0 in /work/app\nok\n' }),
  error: shellBlockModel({ ...base, phase: 'done', text: 'exit 1 in /work/app\nboom\n' }),
  amber: shellBlockModel({ ...base, phase: 'done', text: '[Nothing was written to your folder: /p is read-only. 1 file changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]\nexit 0 in /work/p\n' }),
}

describe('shellEdge', () => {
  it('fixtures are in the states they claim', () => {
    expect([models.running.state, models.ok.state, models.error.state, models.amber.state]).toEqual(['running', 'done', 'failed', 'not-saved'])
  })
  const cases: [keyof typeof models, boolean, string | null][] = [
    ['running', false, null], ['running', true, null],
    ['ok', false, 'green'], ['ok', true, null],
    ['error', false, 'red'], ['error', true, 'red'],
    ['amber', false, 'amber'], ['amber', true, 'amber'],
  ]
  for (const [s, nested, want] of cases) it(`${s}, nested=${nested} -> ${want}`, () => expect(shellEdge(models[s], nested)).toBe(want))
})
