// SKILL_SCREENER_SPEC Phase 3 UI (§06, §08, screens 3–5): the Scan with LLM button (primary without Jev, disabled
// with the reason), the dialog in its three locality variants with the host, "Don't ask again" only for this machine,
// no dialog when none is required, per-file progress with failures, queued state, and Cancel.
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import type { LlmPreflight, SkillScanProgress, SkillSummary } from '../../shared/skills'

vi.mock('../../renderer/src/store/ModelStore', () => ({ useSelectedModel: () => 'qwen3-32b' }))
const { SecurityTab } = await import('../../renderer/src/components/settings/SkillSecurity')
const { LlmScanDialog } = await import('../../renderer/src/components/settings/LlmScanDialog')

const sk = (o: Partial<SkillSummary> = {}): SkillSummary => ({ id: 'i', slug: 'report-builder', description: 'd', origin: 'imported', enabled: false, tier: 'low', trustState: 'ready', indexTokens: 1, bodyTokens: 1, contentHash: '9c1f00', installedAt: 0, updatedAt: 0, scanLabel: 'rules', ...o })
const PF: LlmPreflight = {
  provider: 'mtplx', providerLabel: 'MTPLX', model: 'qwen3-32b', locality: 'this-machine', destination: '127.0.0.1:8000', host: '127.0.0.1',
  textFiles: [{ path: 'SKILL.md', kind: 'instructions', bytes: 1200 }, { path: 'scripts/setup.sh', kind: 'script', bytes: 400 }], skippedFiles: [{ path: 'assets/logo.png', why: 'binary' }],
  tokensIn: 3400, requests: 3, askRequired: true, parsing: 'unknown',
}
let api: Record<string, ReturnType<typeof vi.fn>>
let emit: (p: SkillScanProgress) => void = () => {}
let finish: () => void = () => {}
beforeEach(() => {
  api = {
    skillsScanResult: vi.fn(async () => null),
    skillsScreenerStatus: vi.fn(async () => ({ jev: { available: false, reason: 'no key', consent: false, model: 'j' }, llm: { available: true } })),
    getBackendSettings: vi.fn(async () => ({ provider: 'mtplx' })),
    skillsLlmPreflight: vi.fn(async () => PF),
    skillsScan: vi.fn(() => new Promise((r) => { finish = () => r(null) })),
    skillsScanCancel: vi.fn(async () => true),
    onSkillsScanProgress: vi.fn((cb: (p: SkillScanProgress) => void) => { emit = cb; return () => {} }),
  }
  ;(window as any).api = api
})
afterEach(() => cleanup())
const btn = (t: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.startsWith(t)) as HTMLButtonElement
const ready = async () => { render(<SecurityTab sk={sk()} onOverride={() => {}} />); await waitFor(() => expect(btn('Scan with LLM').disabled).toBe(false)) }

describe('Scan with LLM button', () => {
  it('without Jev it is primary and names the model and provider; the status is asked with the selection', async () => {
    await ready()
    expect(btn('Scan with LLM').className).toContain('skp-btn-pri')
    expect(btn('Scan with LLM').textContent).toBe('Scan with LLMqwen3-32b · MTPLX')
    expect(api.skillsScreenerStatus).toHaveBeenLastCalledWith({ provider: 'mtplx', model: 'qwen3-32b' })
  })
  it('with Jev available it is secondary and keeps its label', async () => {
    api.skillsScreenerStatus.mockResolvedValue({ jev: { available: true, consent: true, model: 'j' }, llm: { available: true } })
    await ready()
    expect(btn('Scan with LLM').className).not.toContain('skp-btn-pri')
    expect(btn('Scan with LLM').textContent).toBe('Scan with LLM')
  })
  it('disabled with the reason on hover when the provider is not configured', async () => {
    api.skillsScreenerStatus.mockResolvedValue({ jev: { available: false, reason: 'x', consent: false, model: 'j' }, llm: { available: false, reason: 'NVIDIA is not configured: add a key in Settings → Provider.' } })
    render(<SecurityTab sk={sk()} onOverride={() => {}} />)
    await waitFor(() => expect(btn('Scan with LLM').parentElement!.getAttribute('title')).toBe('NVIDIA is not configured: add a key in Settings → Provider.'))
    expect(btn('Scan with LLM').disabled).toBe(true)
  })
})

describe('dialog (screen 4)', () => {
  it.each([
    [{ locality: 'this-machine' as const, host: '127.0.0.1' }, 'qwen3-32b via MTPLX at 127.0.0.1.', 'The text stays on this machine. Nothing is sent to any server.'],
    [{ locality: 'network' as const, providerLabel: 'Ollama', host: '192.168.1.20', destination: '192.168.1.20:11434' }, 'qwen3-32b via Ollama at 192.168.1.20.', 'sent to another computer on your network (192.168.1.20)'],
    [{ locality: 'remote' as const, providerLabel: 'OpenRouter', host: 'openrouter.ai', destination: 'OpenRouter and the model provider it routes to' }, 'qwen3-32b via OpenRouter.', 'they are sent to OpenRouter and the model provider it routes to for this one scan'],
  ])('%o renders its own sentence with the host', (o, head, sentence) => {
    render(<LlmScanDialog slug="report-builder" pf={{ ...PF, ...o }} onRun={() => {}} onClose={() => {}} />)
    const where = document.querySelector('[data-where]')!
    expect(where.textContent).toContain(head)
    expect(where.textContent).toContain(sentence)
    expect(!!document.querySelector('input[type="checkbox"]')).toBe(o.locality === 'this-machine')
    expect(document.querySelector('[data-preflight-counts]')!.textContent).toBe('2 text files · about 3,400 tokens in · 3 requests · 1 binary file never sent')
    expect(document.body.textContent).toContain('A clean result means "this model saw nothing", not "safe".')
  })

  it('the button opens the dialog first; "Don\'t ask again" is sent with the scan', async () => {
    await ready()
    act(() => { fireEvent.click(btn('Scan with LLM')) })
    await waitFor(() => expect(document.querySelector('[data-llm-dialog="this-machine"]')).not.toBeNull())
    expect(api.skillsScan).not.toHaveBeenCalled()
    act(() => { fireEvent.click(document.querySelector('input[type="checkbox"]')!) })
    act(() => { fireEvent.click([...document.querySelectorAll('[data-llm-dialog] button')].find((b) => b.textContent === 'Scan with LLM')!) })
    expect(api.skillsScan).toHaveBeenCalledWith('report-builder', 'llm', { provider: 'mtplx', model: 'qwen3-32b', rememberThisMachine: true })
  })

  it('no dialog when none is required; the progress header still states the locality', async () => {
    api.skillsLlmPreflight.mockResolvedValue({ ...PF, askRequired: false })
    await ready()
    act(() => { fireEvent.click(btn('Scan with LLM')) })
    await waitFor(() => expect(document.querySelector('[data-llm-progress]')).not.toBeNull())
    expect(document.querySelector('[data-llm-dialog]')).toBeNull()
    expect(api.skillsScan).toHaveBeenCalledWith('report-builder', 'llm', { provider: 'mtplx', model: 'qwen3-32b' })
    expect(document.querySelector('[data-llm-progress]')!.textContent).toContain('The text stays on this machine.')
  })
})

describe('progress (screen 5)', () => {
  it('per-file states, a failed file with the last rung\'s error, queued, contention, and Cancel', async () => {
    api.skillsLlmPreflight.mockResolvedValue({ ...PF, askRequired: false })
    await ready()
    act(() => { fireEvent.click(btn('Scan with LLM')) })
    await waitFor(() => expect(document.querySelector('[data-llm-progress]')).not.toBeNull())
    act(() => { emit({ slug: 'report-builder', layer: 'llm', done: 0, total: 0, file: '', state: 'queued', model: 'qwen3-32b', locality: 'this-machine' }) })
    expect(document.querySelector('[data-queued]')).not.toBeNull()
    act(() => { emit({ slug: 'report-builder', layer: 'llm', done: 1, total: 3, file: 'SKILL.md', state: 'done' }) })
    act(() => { emit({ slug: 'report-builder', layer: 'llm', done: 2, total: 3, file: 'scripts/setup.sh', state: 'unreadable', error: 'invalid structured output (prompt): reply is not a JSON object', contended: true }) })
    const row = (f: string) => document.querySelector(`[data-llm-progress] [data-file="${f}"]`)!
    expect(document.querySelector('[data-queued]')).toBeNull()
    expect(row('SKILL.md').getAttribute('data-state')).toBe('done')
    expect(row('scripts/setup.sh').textContent).toContain('invalid structured output (prompt): reply is not a JSON object · not scanned')
    expect(row('assets/logo.png').textContent).toContain('binary · never sent')
    expect(row('(bundle)').getAttribute('data-state')).toBe('queued')
    expect(document.querySelector('[data-llm-failed]')!.textContent).toContain('1 file could not be scanned by the LLM.')
    expect(document.body.textContent).toContain('May be slower while a reply is streaming')
    expect(btn('Scan with LLM').disabled).toBe(true)
    act(() => { fireEvent.click(btn('Cancel scan')) })
    expect(api.skillsScanCancel).toHaveBeenCalledWith('report-builder')
    await act(async () => { finish() })
    await waitFor(() => expect(document.querySelector('[data-llm-progress]')).toBeNull())
  })
})
