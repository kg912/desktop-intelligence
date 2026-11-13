/**
 * Exa spend ledger (Settings > Web Search > Usage): spend from costDollars accumulates across chat
 * and worker searches, unreported cost is counted apart (never $0), day rollover and the 30-day
 * window, reset, starting-credit estimate maths and restart, the 402 flow, and no key or query in
 * the ledger or the console. Real SettingsStore on a temp userData folder; Exa is a stubbed fetch.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const USER_DATA = mkdtempSync(join(tmpdir(), 'di-exa-usage-'))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA }, net: { fetch: vi.fn() } }))
afterAll(() => rmSync(USER_DATA, { recursive: true, force: true }))

import { runWebSearch, webSearchWorkerTools } from '../webSearchTools'
import { dayKey, exaUsageSummary, recordExaSearch, resetExaUsage, setExaStartingCredit } from '../ExaUsageLedger'
import { readSettings } from '../../SettingsStore'
import { exaCreditEstimate, parseStartingCredit } from '../../../../shared/webSearch'

const KEY = 'exa-usage-key-SECRET-7f3e'
const QUERY = 'private query about ferries'
const FIX = join(__dirname, 'fixtures')
const fixture = (name: string): string => readFileSync(join(FIX, `${name}.json`), 'utf8')
const LEDGER = join(USER_DATA, 'exa-usage.json')
const SETTINGS = join(USER_DATA, 'app-settings.json')

let replies: Array<{ status: number; body: string }> = []
const fetchMock = vi.fn(async () => {
  const r = replies.shift() ?? { status: 200, body: fixture('search-auto-highlights') }
  return { ok: r.status < 300, status: r.status, text: async () => r.body } as unknown as Response
})
const noCost = (): string => { const j = JSON.parse(fixture('search-auto-highlights')); delete j.costDollars; return JSON.stringify(j) }

beforeEach(() => {
  rmSync(LEDGER, { force: true })
  writeFileSync(SETTINGS, JSON.stringify({ braveSearchEnabled: true, webSearchProvider: 'exa', exaApiKey: KEY, exaSearchType: 'auto' }))
  replies = []
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

const usd = (n: number): number => Math.round(n * 1e6) / 1e6

describe('Exa usage ledger', () => {
  it('accumulates the reported cost of chat and multi-agent worker searches', async () => {
    await runWebSearch(QUERY) // single chat (ChatService calls runWebSearch)
    replies = [{ status: 200, body: fixture('search-deep-synthesis') }]
    await runWebSearch(QUERY)
    await webSearchWorkerTools.call('web_search', { query: QUERY }, { runId: 'r', chatId: 'c', agentId: '1.1' })
    const s = exaUsageSummary()
    expect(usd(s.today.usd)).toBe(0.026)
    expect(s.today).toMatchObject({ searches: 3, unreported: 0 })
    expect(usd(s.last30.usd)).toBe(0.026)
    expect(usd(s.allTime.usd)).toBe(0.026)
    expect(s.daily).toHaveLength(30)
    expect(usd(s.daily[29].usd)).toBe(0.026)
  })

  it('a search with no reported cost is counted as unreported, not as $0', async () => {
    replies = [{ status: 200, body: noCost() }]
    await runWebSearch(QUERY)
    await runWebSearch(QUERY)
    const s = exaUsageSummary()
    expect(s.today).toEqual({ usd: 0.007, searches: 1, unreported: 1 })
    expect(s.allTime.unreported).toBe(1)
    recordExaSearch(NaN)
    recordExaSearch(-1)
    expect(exaUsageSummary().today).toEqual({ usd: 0.007, searches: 1, unreported: 3 })
  })

  it('Brave searches and failed Exa searches record nothing', async () => {
    replies = [{ status: 401, body: fixture('error-401-invalid-key') }]
    await expect(runWebSearch(QUERY)).rejects.toThrow(/401/)
    expect(existsSync(LEDGER)).toBe(false)
  })

  it('keys by local day: rollover starts a new today; the 30-day window drops day 31', () => {
    const d = (y: number, m: number, day: number, h = 12): Date => new Date(y, m - 1, day, h)
    recordExaSearch(1, d(2026, 10, 1)) // 45 days before the "now" below
    recordExaSearch(0.5, d(2026, 10, 17)) // exactly 29 days before: oldest day in the window
    recordExaSearch(0.25, d(2026, 11, 14, 23))
    recordExaSearch(0.125, d(2026, 11, 15, 0)) // just after midnight: the next day
    const s = exaUsageSummary(d(2026, 11, 15, 9))
    expect(s.today).toEqual({ usd: 0.125, searches: 1, unreported: 0 })
    expect(s.daily[28].usd).toBe(0.25)
    expect(s.daily[0].usd).toBe(0.5)
    expect(s.last30).toEqual({ usd: 0.875, searches: 3, unreported: 0 })
    expect(s.allTime).toEqual({ usd: 1.875, searches: 4, unreported: 0 })
    expect(dayKey(d(2026, 1, 5))).toBe('2026-01-05')
  })

  it('reset clears every day and the 402 flag', async () => {
    await runWebSearch(QUERY)
    replies = [{ status: 402, body: fixture('error-402-payment-required') }]
    await expect(runWebSearch(QUERY)).rejects.toThrow(/402/)
    resetExaUsage()
    const s = exaUsageSummary()
    expect(s.allTime).toEqual({ usd: 0, searches: 0, unreported: 0 })
    expect(s.outOfCredits).toBe(false)
  })

  it('402 sets out-of-credits (spend kept); the next successful search clears it', async () => {
    await runWebSearch(QUERY)
    replies = [{ status: 402, body: fixture('error-402-payment-required') }]
    await expect(webSearchWorkerTools.call('web_search', { query: QUERY }, { runId: 'r', chatId: 'c', agentId: '1.1' })).rejects.toThrow(/402/)
    expect(exaUsageSummary()).toMatchObject({ outOfCredits: true, allTime: { searches: 1 } })
    await runWebSearch(QUERY)
    expect(exaUsageSummary()).toMatchObject({ outOfCredits: false, allTime: { searches: 2 } })
  })

  it('starting credit: estimate is credit minus spend since it was entered; updating restarts the count', () => {
    recordExaSearch(10) // spend before the credit was entered is not counted
    setExaStartingCredit(20)
    expect(readSettings().exaStartingCredit).toEqual({ usd: 20, spentAtStart: 10 })
    recordExaSearch(4)
    let s = exaUsageSummary()
    expect(exaCreditEstimate(s.startingCredit!, s.allTime.usd)).toEqual({ left: 16, pct: 80, level: 'ok' })
    recordExaSearch(12)
    s = exaUsageSummary()
    expect(exaCreditEstimate(s.startingCredit!, s.allTime.usd)).toEqual({ left: 4, pct: 20, level: 'low' })
    recordExaSearch(10)
    s = exaUsageSummary()
    expect(exaCreditEstimate(s.startingCredit!, s.allTime.usd)).toEqual({ left: 0, pct: 0, level: 'out' })
    setExaStartingCredit(50) // restart from now
    s = exaUsageSummary()
    expect(exaCreditEstimate(s.startingCredit!, s.allTime.usd)).toEqual({ left: 50, pct: 100, level: 'ok' })
    resetExaUsage() // reset keeps the credit and restarts its count from $0
    expect(readSettings().exaStartingCredit).toEqual({ usd: 50, spentAtStart: 0 })
    recordExaSearch(25)
    s = exaUsageSummary()
    expect(exaCreditEstimate(s.startingCredit!, s.allTime.usd)).toEqual({ left: 25, pct: 50, level: 'ok' })
    setExaStartingCredit(null)
    expect(readSettings().exaStartingCredit).toBeUndefined()
    expect(exaUsageSummary().startingCredit).toBeNull()
  })

  it('parses a typed starting credit: positive finite amounts only', () => {
    expect(parseStartingCredit('130')).toBe(130)
    expect(parseStartingCredit(' 2.5 ')).toBe(2.5)
    for (const bad of ['', 'abc', '0', '-5', 'Infinity', '1e9', null, undefined, {}]) expect(parseStartingCredit(bad)).toBeNull()
  })

  it('the ledger holds amounts and counts only: no key, query or results; the key is never logged', async () => {
    const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m))
    try {
      await runWebSearch(QUERY)
      replies = [{ status: 402, body: fixture('error-402-payment-required') }]
      await expect(runWebSearch(QUERY)).rejects.toThrow()
      setExaStartingCredit(5)
      resetExaUsage()
      await runWebSearch(QUERY)
      const ledger = readFileSync(LEDGER, 'utf8')
      expect(ledger).not.toContain(KEY)
      expect(ledger).not.toContain('ferries')
      expect(ledger).not.toContain('http')
      expect(Object.keys(JSON.parse(ledger)).sort()).toEqual(['days', 'outOfCredits', 'schema'])
      expect(JSON.stringify(spies.map((s) => s.mock.calls))).not.toContain(KEY)
    } finally {
      spies.forEach((s) => s.mockRestore())
    }
  })

  it('an unreadable ledger starts empty and a failed write never fails the search', async () => {
    writeFileSync(LEDGER, '{not json')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(exaUsageSummary().allTime.searches).toBe(0)
      rmSync(LEDGER, { force: true })
      const { mkdirSync } = await import('fs')
      mkdirSync(`${LEDGER}.tmp`) // rename target blocked: writeFileSync to a directory throws
      const out = await runWebSearch(QUERY)
      expect(out.normalized.costDollars).toBe(0.007)
      rmSync(`${LEDGER}.tmp`, { recursive: true, force: true })
    } finally {
      warn.mockRestore()
    }
  })
})
