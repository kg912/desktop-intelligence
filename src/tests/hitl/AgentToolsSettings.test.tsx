// specs/agent-parity-part-2.md 3.4 (D12, D13): the project-instructions toggle in File System Access and the
// "Read web pages" toggle in Web Search, with the mockup's helper text; each change saves at once.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { FsAccessSettingsPanel } from '../../renderer/src/components/settings/FsAccessSettingsPanel'
import { MCPSettingsPanel } from '../../renderer/src/components/settings/MCPSettingsPanel'
import { defaultFsAccessSettings } from '../../shared/fsAccess'
import type { AgentToolsSettings } from '../../shared/agentTools'

let agentTools: AgentToolsSettings
const saveAgentTools = vi.fn()

beforeEach(() => {
  agentTools = { projectContext: true, webFetch: true }
  saveAgentTools.mockReset().mockImplementation(async (s: AgentToolsSettings) => (agentTools = { ...s }))
  ;(window as any).api = {
    fsGetSettings: async () => ({ settings: defaultFsAccessSettings(), dataFolder: '/Users/you/Library/Application Support/Desktop Intelligence', home: '/Users/you' }),
    fsSaveSettings: async (s: unknown) => ({ settings: s, rejected: [] }),
    fsListChatGrants: async () => [],
    getSandboxStatus: async () => ({ supported: true, ready: true, errors: [], warnings: [], baselineDenyRead: [], activePolicies: [] }),
    mcpGetSettings: async () => ({ braveEnabled: false, braveApiKey: '', maxSearchLoops: 4, webSearchProvider: 'brave', exaApiKey: '', exaSearchType: 'auto', exaContentMode: 'highlights' }),
    exaUsageGet: async () => null,
    agentToolsGetSettings: async () => ({ ...agentTools }),
    agentToolsSaveSettings: (s: AgentToolsSettings) => saveAgentTools(s),
  }
})
afterEach(cleanup)

describe('File System Access → Project instructions', () => {
  it('shows the section, switch and helper text; turning it off saves at once and keeps web_fetch as it is', async () => {
    render(<FsAccessSettingsPanel />)
    const sw = await screen.findByRole('switch', { name: "Give agents the project's CLAUDE.md or AGENTS.md from allowed folders" })
    expect(screen.getByText('Project instructions')).toBeTruthy()
    expect(screen.getByText('Read from the top of each allowed folder, up to 24,000 characters. Counts as file content for the exfiltration guard, so web search and other tools ask first. Off: agents start with no project guidance.')).toBeTruthy()
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'))
    fireEvent.click(sw)
    await waitFor(() => expect(saveAgentTools).toHaveBeenCalledWith({ projectContext: false, webFetch: true }))
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'))
  })
})

describe('Web Search → Read web pages', () => {
  it('is shown even with web search off (no key needed); turning it off saves at once', async () => {
    agentTools = { projectContext: false, webFetch: true }
    render(<MCPSettingsPanel />)
    const sw = await screen.findByRole('switch', { name: 'Let agents read a web page from its address' })
    expect(screen.getByText('Read web pages')).toBeTruthy()
    expect(screen.getByText('Fetched on this computer, no key needed. Never to local or private addresses, no cookies. After files were read, each fetch asks first and shows the address.')).toBeTruthy()
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'))
    fireEvent.click(sw)
    await waitFor(() => expect(saveAgentTools).toHaveBeenCalledWith({ projectContext: false, webFetch: false }))
  })
})
