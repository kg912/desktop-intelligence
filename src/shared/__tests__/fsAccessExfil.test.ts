// Multi-agent file access Phase 2 (spec 3.1, docs/exfiltration-guard.md "Setting"): the exfiltration guard settings.
import { describe, it, expect } from 'vitest'
import { defaultFsAccessSettings, sanitizeFsAccessSettings, validateLocalOnlyTool } from '../fsAccess'

describe('exfiltration guard settings', () => {
  it('defaults: the guard asks, no tool is declared local', () => {
    const d = defaultFsAccessSettings()
    expect([d.exfiltrationGuard, d.localOnlyTools]).toEqual(['ask', []])
  })

  it('an old settings file (no guard fields) loads with the defaults and keeps everything else', () => {
    const old = { enabled: false, roots: [{ path: '/Users/you/p', access: 'read', askBeforeEdit: true, addedAt: 3 }], blockedNames: ['.env'] }
    expect(sanitizeFsAccessSettings(old)).toEqual({ ...old, exfiltrationGuard: 'ask', localOnlyTools: [] })
  })

  it('keeps "off", maps anything else to "ask"', () => {
    expect(sanitizeFsAccessSettings({ exfiltrationGuard: 'off' }).exfiltrationGuard).toBe('off')
    for (const v of ['OFF', 'never', true, 0, null]) expect(sanitizeFsAccessSettings({ exfiltrationGuard: v }).exfiltrationGuard).toBe('ask')
  })

  it('localOnlyTools: drops non-strings, invalid names, web search under any of its names, and duplicates', () => {
    const s = sanitizeFsAccessSettings({
      localOnlyTools: ['calc__add', 42, '', 'has space', 'web_search', 'brave_web_search', 'builtin__web_search', 'builtin__brave_web_search', 'calc__add', 'calc', 'get_ticker_price'],
    })
    expect(s.localOnlyTools).toEqual(['calc__add', 'calc', 'get_ticker_price'])
  })

  it('validateLocalOnlyTool gives plain reasons', () => {
    expect(validateLocalOnlyTool('')).toBe('Enter a tool name, for example calc__add, or a server name such as calc.')
    expect(validateLocalOnlyTool('a b')).toBe('A tool name has no spaces.')
    expect(validateLocalOnlyTool('x'.repeat(101))).toBe('Keep the name under 100 characters.')
    expect(validateLocalOnlyTool('web_search')).toBe('Web search sends your query off this computer, so it cannot be listed.')
    expect(validateLocalOnlyTool('builtin__brave_web_search')).toBe('Web search sends your query off this computer, so it cannot be listed.')
    expect(validateLocalOnlyTool('notes__search', ['notes'])).toBe('notes is a remote (HTTP) MCP server: its tools send data off this computer.')
    expect(validateLocalOnlyTool('notes', ['notes'])).toBe('notes is a remote (HTTP) MCP server: its tools send data off this computer.')
    expect(validateLocalOnlyTool('calc__add', ['notes'])).toBeNull()
  })
})
