// UI_POLISH_AND_SKILLS_FIXES_SPEC §8: token totals read "9.4M", not "9423.2k"; below a million the k format is unchanged.
// The run-totals layout (chip on one line in the 248 px column) is checked in real layout by src/tests/geometry.
import { describe, it, expect } from 'vitest'
import { formatTokens } from '../../renderer/src/components/chat/MultiAgentSidebarView'

describe('formatTokens', () => {
  it('k below one million, M at one million and above', () => {
    expect(formatTokens(999)).toBe('999')
    expect(formatTokens(1_500)).toBe('1.5k')
    expect(formatTokens(999_999)).toBe('1000.0k') // below a million: the existing k format, unchanged
    expect(formatTokens(1_000_000)).toBe('1.0M')
    expect(formatTokens(9_423_200)).toBe('9.4M')
  })
})
