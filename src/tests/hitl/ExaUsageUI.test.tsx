/**
 * Settings > Web Search > Exa > Usage, every state of specs/designs/exa-usage-mockups.html:
 * spend only, with estimate (ok / low / out), out of credits (402), no data, unreported note,
 * add / update / remove starting credit, invalid amounts, and Reset with its inline confirm.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { ExaUsageSection } from '../../renderer/src/components/settings/ExaUsageSection'
import { MCPSettingsPanel } from '../../renderer/src/components/settings/MCPSettingsPanel'
import type { ExaSpend, ExaUsageSummary } from '../../shared/webSearch'

afterEach(cleanup)

const sp = (usd: number, searches: number, unreported = 0): ExaSpend => ({ usd, searches, unreported })
const zero = sp(0, 0)
const daily = (): ExaSpend[] => Array.from({ length: 30 }, (_, i) => (i % 4 === 0 ? zero : sp(0.007 * (i + 1), i + 1)))
const DATA: ExaUsageSummary = {
  today: sp(0.084, 12), last30: sp(3.36, 480), allTime: sp(14.56, 2070), daily: daily(), outOfCredits: false, startingCredit: null,
}
const EMPTY: ExaUsageSummary = { today: zero, last30: zero, allTime: zero, daily: Array(30).fill(zero), outOfCredits: false, startingCredit: null }

let api: { exaUsageGet: ReturnType<typeof vi.fn>; exaUsageReset: ReturnType<typeof vi.fn>; exaUsageSetCredit: ReturnType<typeof vi.fn> }
function mount(u: ExaUsageSummary): void {
  api.exaUsageGet.mockResolvedValue(u)
  render(<ExaUsageSection />)
}
const ready = (): Promise<unknown> => waitFor(() => expect(screen.getByTestId('exa-usage')).toBeTruthy())

beforeEach(() => {
  api = {
    exaUsageGet: vi.fn(),
    exaUsageReset: vi.fn(async () => EMPTY),
    exaUsageSetCredit: vi.fn(),
  }
  ;(window as unknown as { api: unknown }).api = api
})

describe('Exa Usage section', () => {
  it('spend only: today, 30 days and all time with search counts, a 30-bar chart, no estimate, add-credit offer and links', async () => {
    mount(DATA)
    await ready()
    expect(screen.getByTestId('stat-Today').textContent).toBe('Today$0.08412 searches')
    expect(screen.getByTestId('stat-Last 30 days').textContent).toBe('Last 30 days$3.36480 searches')
    expect(screen.getByTestId('stat-All time').textContent).toBe('All time$14.562,070 searches')
    const bars = screen.getByTestId('usage-chart').querySelectorAll('i')
    expect(bars).toHaveLength(30)
    expect(bars[0].getAttribute('title')).toBe('No searches')
    expect(bars[29].className).toContain('bg-[#7aa2f7]')
    expect(bars[29].className).not.toContain('/50')
    expect(screen.getByText('spend recorded by Desktop Intelligence, this device only')).toBeTruthy()
    expect(screen.queryByTestId('usage-estimate')).toBeNull()
    expect(screen.getByRole('button', { name: 'Add starting credit' })).toBeTruthy()
    expect(screen.queryByTestId('usage-unreported')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    const dash = screen.getByRole('link', { name: 'Open Exa dashboard ↗' })
    expect(dash.getAttribute('href')).toBe('https://dashboard.exa.ai')
    expect(dash.getAttribute('target')).toBe('_blank')
    expect(screen.getByRole('button', { name: 'Reset usage' })).toBeTruthy()
  })

  it('with estimate: ≈ left of starting credit, labelled estimate, green bar; never called a balance', async () => {
    // credit 130 entered at all-time 11.20 → spent since 3.36 → left 126.64 (97 %)
    mount({ ...DATA, startingCredit: { usd: 130, spentAtStart: 11.2 } })
    await ready()
    const est = screen.getByTestId('usage-estimate')
    expect(est.textContent).toContain('≈ $126.64of $130.00 starting credit')
    expect(est.textContent).toContain('estimate')
    expect(est.textContent).not.toMatch(/\bbalance:/i)
    const bar = screen.getByRole('progressbar')
    expect(bar.getAttribute('aria-valuenow')).toBe('97')
    expect(bar.getAttribute('data-level')).toBe('ok')
    expect((bar.firstChild as HTMLElement).className).toContain('bg-[#10b981]')
    expect((screen.getByLabelText('Starting credit in dollars') as HTMLInputElement).value).toBe('130')
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add starting credit' })).toBeNull()
  })

  it('estimate below 25 % is amber; nothing left is red at 0 %', async () => {
    mount({ ...DATA, startingCredit: { usd: 3, spentAtStart: 11.2 } }) // spent 3.36 of 3 → 0
    await ready()
    expect(screen.getByRole('progressbar').getAttribute('data-level')).toBe('out')
    expect(screen.getByTestId('usage-estimate').textContent).toContain('≈ $0.000of $3.00')
    cleanup()
    mount({ ...DATA, startingCredit: { usd: 4, spentAtStart: 11.2 } }) // 0.64 of 4 = 16 %
    await ready()
    const bar = screen.getByRole('progressbar')
    expect(bar.getAttribute('data-level')).toBe('low')
    expect(bar.getAttribute('aria-valuenow')).toBe('16')
    expect((bar.firstChild as HTMLElement).className).toContain('bg-[#f59e0b]')
  })

  it('add starting credit: Update sends the amount; a bad amount shows an error and sends nothing; Cancel closes', async () => {
    mount(DATA)
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Add starting credit' }))
    const input = screen.getByLabelText('Starting credit in dollars')
    fireEvent.change(input, { target: { value: '-4' } })
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    expect(screen.getByRole('alert').textContent).toBe('Enter an amount above $0.')
    expect(api.exaUsageSetCredit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Add starting credit' })).toBeTruthy()

    api.exaUsageSetCredit.mockResolvedValue({ ...DATA, startingCredit: { usd: 50, spentAtStart: 14.56 } })
    fireEvent.click(screen.getByRole('button', { name: 'Add starting credit' }))
    fireEvent.change(screen.getByLabelText('Starting credit in dollars'), { target: { value: '50' } })
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    expect(api.exaUsageSetCredit).toHaveBeenCalledWith(50)
    await waitFor(() => expect(screen.getByTestId('usage-estimate').textContent).toContain('≈ $50.00of $50.00 starting credit'))
  })

  it('updating the amount restarts the count; Remove clears it', async () => {
    mount({ ...DATA, startingCredit: { usd: 20, spentAtStart: 11.2 } })
    await ready()
    api.exaUsageSetCredit.mockResolvedValueOnce({ ...DATA, startingCredit: { usd: 25, spentAtStart: 14.56 } })
    fireEvent.change(screen.getByLabelText('Starting credit in dollars'), { target: { value: '25' } })
    fireEvent.keyDown(screen.getByLabelText('Starting credit in dollars'), { key: 'Enter' })
    expect(api.exaUsageSetCredit).toHaveBeenCalledWith(25)
    await waitFor(() => expect(screen.getByTestId('usage-estimate').textContent).toContain('≈ $25.00of $25.00'))
    api.exaUsageSetCredit.mockResolvedValueOnce(DATA)
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(api.exaUsageSetCredit).toHaveBeenLastCalledWith(null)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add starting credit' })).toBeTruthy())
  })

  it('out of credits (402): alert with dashboard link, stats and chart kept, estimate hidden', async () => {
    mount({ ...DATA, outOfCredits: true, startingCredit: { usd: 130, spentAtStart: 11.2 } })
    await ready()
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Exa says you are out of credits. Searches fail until you add credits or switch to Brave.')
    expect(alert.querySelector('a')?.getAttribute('href')).toBe('https://dashboard.exa.ai')
    expect(screen.getByTestId('stat-Today')).toBeTruthy()
    expect(screen.getByTestId('usage-chart')).toBeTruthy()
    expect(screen.queryByTestId('usage-estimate')).toBeNull()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add starting credit' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Reset usage' })).toBeTruthy()
  })

  it('no data yet: explains what will appear, with the dashboard link and nothing else', async () => {
    mount(EMPTY)
    await ready()
    expect(screen.getByTestId('usage-empty').textContent).toContain('No Exa searches recorded yet')
    expect(screen.getByRole('link', { name: 'Open Exa dashboard ↗' })).toBeTruthy()
    expect(screen.queryByTestId('usage-chart')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reset usage' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add starting credit' })).toBeNull()
  })

  it('unreported cost: counted apart with an amber note, never as $0', async () => {
    mount({ ...DATA, last30: sp(3.36, 480, 3), allTime: sp(14.56, 2070, 3) })
    await ready()
    expect(screen.getByTestId('usage-unreported').textContent).toBe('3 searches in the last 30 days returned no cost and are not included above.')
    expect(screen.getByTestId('stat-Last 30 days').textContent).toContain('480 searches')
    cleanup()
    // a day with only unreported searches shows no bar height and says why
    const d = Array(30).fill(zero); d[29] = sp(0, 0, 1)
    mount({ ...EMPTY, today: sp(0, 0, 1), last30: sp(0, 0, 1), allTime: sp(0, 0, 1), daily: d })
    await ready()
    expect(screen.getByTestId('usage-unreported').textContent).toBe('1 search in the last 30 days returned no cost and is not included above.')
    expect(screen.getByTestId('usage-chart').querySelectorAll('i')[29].getAttribute('title')).toBe('1 with no reported cost')
  })

  it('reset asks inline first; Cancel keeps the data, Clear usage resets to the empty state', async () => {
    mount(DATA)
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Reset usage' }))
    expect(screen.getByTestId('usage-confirm').textContent).toContain('Clear all recorded usage on this device? This cannot be undone.')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.exaUsageReset).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Reset usage' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reset usage' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear usage' }))
    expect(api.exaUsageReset).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByTestId('usage-empty')).toBeTruthy())
  })

  it('shows in the Exa pane under the API key, not in the Brave pane', async () => {
    ;(window as unknown as { api: Record<string, unknown> }).api = {
      ...api,
      exaUsageGet: vi.fn(async () => DATA),
      mcpGetSettings: vi.fn(async () => ({
        braveEnabled: true, braveApiKey: '', maxSearchLoops: 4, keepSearchResultsInContext: false, webSearchProvider: 'exa',
        exaApiKey: 'x', exaSearchType: 'auto', exaContentMode: 'highlights', exaMaxCharacters: 3000, exaNumResults: 5, exaFreshness: 'default',
      })),
      mcpSaveSettings: vi.fn(),
    }
    render(<MCPSettingsPanel />)
    await waitFor(() => expect(screen.getByTestId('exa-usage')).toBeTruthy())
    const pane = screen.getByTestId('pane-exa')
    const sections = Array.from(pane.children)
    expect(sections[1].getAttribute('data-testid')).toBe('exa-usage')
    fireEvent.click(screen.getByRole('button', { name: /Brave Search/ }))
    expect(screen.queryByTestId('exa-usage')).toBeNull()
  })
})
