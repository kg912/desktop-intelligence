// Multi-agent file access Phase 6 (spec 3.9): the saved run answer may end with the journal's "Files changed" block;
// it is still that run's answer, so its claim chips stay.
import { describe, it, expect } from 'vitest'
import { isRunAnswer } from '../claimsView'

describe('isRunAnswer', () => {
  it('the answer itself, or the answer followed by the Files changed block', () => {
    expect(isRunAnswer('Done [1.1].', 'Done [1.1].')).toBe(true)
    expect(isRunAnswer('Done [1.1].\n\nFiles changed in this run:\n- /Users/you/p/a.ts (+1 −1, 1.1)', 'Done [1.1].')).toBe(true)
  })
  it('anything else is not', () => {
    expect(isRunAnswer('Done [1.1]. And more.', 'Done [1.1].')).toBe(false)
    expect(isRunAnswer('Done [1.1].', undefined)).toBe(false)
    expect(isRunAnswer('Other', 'Done')).toBe(false)
  })
})
