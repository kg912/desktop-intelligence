// McpPermissionDialog for an ordinary tool request, and the renderer CSP pin (remote images and requests stay blocked,
// so an answer cannot leak data through a markdown image URL).
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { readFileSync } from 'fs'
import { join } from 'path'
import { McpPermissionDialog } from '../../renderer/src/components/chat/McpPermissionDialog'
import type { McpToolPermissionRequest } from '../../shared/types'

afterEach(cleanup)

const request = (over: Partial<McpToolPermissionRequest> = {}): McpToolPermissionRequest => ({
  serverName: 'builtin', toolName: 'web_search', args: { query: 'Ship the parser on Friday', count: 5 }, requestId: 'q1', chatId: 'c1', timeoutMs: 60_000, ...over,
})

describe('McpPermissionDialog', () => {
  it('an ordinary tool request offers Allow this session', () => {
    render(<McpPermissionDialog request={request({ serverName: 'notes', toolName: 'notes__search' })} onRespond={() => {}} />)
    expect(screen.getByText('Allow this session')).toBeTruthy()
  })
})

describe('renderer Content-Security-Policy pin', () => {
  it('keeps remote images and requests blocked', () => {
    const html = readFileSync(join(__dirname, '../../renderer/index.html'), 'utf8')
    const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? ''
    const directives = Object.fromEntries(csp.split(';').map((d) => d.trim()).filter(Boolean).map((d) => [d.split(/\s+/)[0], d.split(/\s+/).slice(1).join(' ')]))
    expect([directives['img-src'], directives['connect-src'], directives['default-src']]).toEqual(["'self' data: blob:", "'self'", "'self'"])
  })
})
