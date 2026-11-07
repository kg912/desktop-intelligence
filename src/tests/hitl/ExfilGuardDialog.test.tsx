// Exfiltration guard dialog (docs/exfiltration-guard.md "What the dialog offers", spec 3.7 / 3.11 item 3) and the
// renderer CSP pin ("Other exits").
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { readFileSync } from 'fs'
import { join } from 'path'
import { McpPermissionDialog } from '../../renderer/src/components/chat/McpPermissionDialog'
import type { McpToolPermissionRequest } from '../../shared/types'

afterEach(cleanup)

const request = (over: Partial<McpToolPermissionRequest> = {}): McpToolPermissionRequest => ({
  serverName: 'builtin', toolName: 'web_search', args: { query: 'Ship the parser on Friday', count: 5 }, requestId: 'q1', chatId: 'c1', timeoutMs: 60_000, exfil: true, ...over,
})

describe('the exfiltration guard variant of McpPermissionDialog', () => {
  it('single chat: the banner, the tool and the full arguments in view; only Deny and Allow once', () => {
    render(<McpPermissionDialog request={request()} onRespond={() => {}} />)
    expect(screen.getByTestId('exfil-banner').textContent).toBe('This chat has read files from your folders. This call can send data off your computer.')
    expect(screen.getByTestId('exfil-args').textContent).toBe(JSON.stringify({ query: 'Ship the parser on Friday', count: 5 }, null, 2))
    expect(screen.getByText('web_search')).toBeTruthy()
    expect(screen.queryByText('Allow this session')).toBeNull()
    expect(screen.queryByTestId('args-toggle')).toBeNull()
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Deny', 'Allow once'])
  })

  it('multi-agent: "This agent has read files…", the agent block, and no trust or block buttons', () => {
    render(<McpPermissionDialog request={request({ agent: { runId: 'r1', agentId: '1.2', role: 'Researcher', model: 'm/w' } })} onRespond={() => {}} />)
    expect(screen.getByTestId('exfil-banner').textContent).toBe('This agent has read files from your folders. This call can send data off your computer.')
    expect(screen.getByText('1.2 · Researcher')).toBeTruthy()
    expect(screen.queryByText('Allow all from this agent')).toBeNull()
    expect(screen.queryByText('Block this agent')).toBeNull()
  })

  it('Allow once approves this call only; Deny denies', () => {
    const onRespond = vi.fn()
    const { unmount } = render(<McpPermissionDialog request={request()} onRespond={onRespond} />)
    fireEvent.click(screen.getByText('Allow once'))
    unmount()
    render(<McpPermissionDialog request={request({ requestId: 'q2' })} onRespond={onRespond} />)
    fireEvent.click(screen.getByText('Deny'))
    expect(onRespond.mock.calls.map(([r]) => [r.requestId, r.approved, r.alwaysAllow])).toEqual([['q1', true, false], ['q2', false, false]])
  })

  it('an ordinary tool request is unchanged (Allow this session still offered)', () => {
    render(<McpPermissionDialog request={request({ exfil: undefined, serverName: 'notes', toolName: 'notes__search' })} onRespond={() => {}} />)
    expect(screen.queryByTestId('exfil-banner')).toBeNull()
    expect(screen.getByText('Allow this session')).toBeTruthy()
  })
})

describe('renderer Content-Security-Policy pin', () => {
  it('keeps remote images and requests blocked (an exit the guard does not cover)', () => {
    const html = readFileSync(join(__dirname, '../../renderer/index.html'), 'utf8')
    const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? ''
    const directives = Object.fromEntries(csp.split(';').map((d) => d.trim()).filter(Boolean).map((d) => [d.split(/\s+/)[0], d.split(/\s+/).slice(1).join(' ')]))
    expect([directives['img-src'], directives['connect-src'], directives['default-src']]).toEqual(["'self' data: blob:", "'self'", "'self'"])
  })
})
