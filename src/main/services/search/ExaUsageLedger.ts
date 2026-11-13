// Exa spend ledger (Settings > Web Search > Usage). Exa has no balance API for a normal key,
// so DI records the costDollars of every search it makes, chat and multi-agent workers alike.
// Lives in the app data folder (exa-usage.json), keyed by local day. Holds amounts and counts
// only: no queries, results or keys. Ledger failures are logged and never fail a search.

import { app } from 'electron'
import { join } from 'path'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { readSettings, writeSettings } from '../SettingsStore'
import type { ExaSpend, ExaUsageSummary } from '../../../shared/webSearch'

interface LedgerFile {
  schema: 1
  /** YYYY-MM-DD (local) → that day's spend. */
  days: Record<string, ExaSpend>
  outOfCredits: boolean
}

const ledgerPath = (): string => join(app.getPath('userData'), 'exa-usage.json')
const empty = (): LedgerFile => ({ schema: 1, days: {}, outOfCredits: false })
const zero = (): ExaSpend => ({ usd: 0, searches: 0, unreported: 0 })

/** Local calendar day: "today" is the user's day, not UTC's. */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function load(): LedgerFile {
  try {
    const p = ledgerPath()
    if (!existsSync(p)) return empty()
    const j = JSON.parse(readFileSync(p, 'utf8')) as Partial<LedgerFile>
    return { schema: 1, days: j.days && typeof j.days === 'object' ? j.days : {}, outOfCredits: j.outOfCredits === true }
  } catch (err) {
    console.warn('[ExaUsage] ledger unreadable, starting empty:', (err as Error).message)
    return empty()
  }
}

/** Temp file + rename, so a crash mid-write never leaves a torn ledger. Sync, so parallel workers cannot interleave. */
function save(l: LedgerFile): void {
  const p = ledgerPath()
  writeFileSync(`${p}.tmp`, JSON.stringify(l), 'utf8')
  renameSync(`${p}.tmp`, p)
}

/** One successful Exa search. A missing or invalid cost is counted as unreported, never as $0. Clears the 402 flag. */
export function recordExaSearch(costDollars: number | undefined, now = new Date()): void {
  try {
    const l = load()
    const day = (l.days[dayKey(now)] ??= zero())
    if (typeof costDollars === 'number' && Number.isFinite(costDollars) && costDollars >= 0) {
      day.usd += costDollars
      day.searches++
    } else {
      day.unreported++
    }
    l.outOfCredits = false
    save(l)
  } catch (err) {
    console.warn('[ExaUsage] record failed:', (err as Error).message)
  }
}

/** Exa answered 402: the Usage section shows the out-of-credits alert until the next successful search. */
export function recordExaOutOfCredits(): void {
  try {
    const l = load()
    l.outOfCredits = true
    save(l)
  } catch (err) {
    console.warn('[ExaUsage] record failed:', (err as Error).message)
  }
}

const add = (a: ExaSpend, b: ExaSpend | undefined): ExaSpend =>
  b ? { usd: a.usd + b.usd, searches: a.searches + b.searches, unreported: a.unreported + b.unreported } : a

export function exaUsageSummary(now = new Date()): ExaUsageSummary {
  const l = load()
  const daily: ExaSpend[] = []
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    daily.push(add(zero(), l.days[dayKey(d)]))
  }
  const credit = readSettings().exaStartingCredit
  return {
    today: daily[29],
    last30: daily.reduce(add, zero()),
    allTime: Object.values(l.days).reduce(add, zero()),
    daily,
    outOfCredits: l.outOfCredits,
    startingCredit: credit && Number.isFinite(credit.usd) && Number.isFinite(credit.spentAtStart) ? credit : null,
  }
}

/** Clears every recorded day and the 402 flag. A starting credit is kept and its count restarts from $0. */
export function resetExaUsage(): void {
  rmSync(ledgerPath(), { force: true })
  const credit = readSettings().exaStartingCredit
  if (credit) writeSettings({ exaStartingCredit: { usd: credit.usd, spentAtStart: 0 } })
}

/** Sets (or, with null, removes) the starting credit. Setting it again restarts the count from now. */
export function setExaStartingCredit(usd: number | null): void {
  writeSettings({ exaStartingCredit: usd === null ? undefined : { usd, spentAtStart: exaUsageSummary().allTime.usd } })
}
