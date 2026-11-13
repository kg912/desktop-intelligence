import { useEffect, useState } from 'react'
import { cn } from '../../lib/utils'
import { EXA_DASHBOARD_URL, exaCreditEstimate, formatUsd, parseStartingCredit } from '../../../../shared/webSearch'
import type { ExaSpend, ExaUsageSummary } from '../../../../shared/webSearch'

// Settings > Web Search > Exa > Usage (mockup: specs/designs/exa-usage-mockups.html).
// Exa has no balance API for a normal key: this shows spend recorded by DI on this device,
// plus an optional estimate from a starting credit, always labelled as an estimate.

const box = 'bg-[#111] border-[0.5px] border-white/[0.09] rounded-[10px]'
const lnk = 'font-mono text-[11px] text-content-muted underline underline-offset-[3px] decoration-white/20 hover:text-white/60 bg-transparent border-0 p-0 cursor-pointer'
const btn = 'text-[11px] font-medium rounded-lg px-3 py-1.5 border-[0.5px] border-white/[0.09] bg-[#111] text-white/60 hover:text-white/90 hover:border-white/[0.18]'
const hint = 'text-[11px] text-content-muted leading-normal m-0'

const DashLink = ({ className }: { className?: string }) => (
  <a href={EXA_DASHBOARD_URL} target="_blank" rel="noreferrer" className={className ?? lnk}>Open Exa dashboard ↗</a>
)

function Stat({ k, s }: { k: string; s: ExaSpend }) {
  return (
    <div className={cn(box, 'px-3 py-2.5 flex flex-col gap-0.5 min-w-0')} data-testid={`stat-${k}`}>
      <span className="font-mono text-[10.5px] text-content-muted">{k}</span>
      <span className="font-mono text-lg font-medium text-white tracking-[-0.01em]">{formatUsd(s.usd)}</span>
      <span className="font-mono text-[10.5px] text-white/[0.22]">{s.searches.toLocaleString('en-US')} {s.searches === 1 ? 'search' : 'searches'}</span>
    </div>
  )
}

function Chart({ daily }: { daily: ExaSpend[] }) {
  const max = Math.max(...daily.map((d) => d.usd))
  return (
    <>
      <div className="flex items-end gap-[3px] h-14 pt-1.5" aria-label="Daily spend, last 30 days" data-testid="usage-chart">
        {daily.map((d, i) => d.usd === 0
          ? <i key={i} className="flex-1 min-w-[3px] block h-0.5 rounded-t-sm bg-white/[0.08]" title={d.unreported ? `${d.unreported} with no reported cost` : 'No searches'} />
          : <i key={i} className={cn('flex-1 min-w-[3px] block rounded-t-sm', i === daily.length - 1 ? 'bg-[#7aa2f7]' : 'bg-[#7aa2f7]/50')}
              style={{ height: `${Math.max(6, Math.round((d.usd / max) * 100))}%` }} title={formatUsd(d.usd)} />)}
      </div>
      <div className="flex justify-between font-mono text-[10px] text-white/[0.22]"><span>30 days ago</span><span>today</span></div>
    </>
  )
}

export function ExaUsageSection() {
  const [u, setU] = useState<ExaUsageSummary | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [adding, setAdding] = useState(false)
  const [creditText, setCreditText] = useState('')
  const [creditError, setCreditError] = useState(false)

  const show = (s: ExaUsageSummary): void => {
    setU(s)
    setCreditText(s.startingCredit ? String(s.startingCredit.usd) : '')
    setCreditError(false)
  }
  useEffect(() => { window.api.exaUsageGet().then(show).catch(console.error) }, [])
  if (!u) return null

  const empty = u.allTime.searches + u.allTime.unreported === 0
  const credit = u.startingCredit

  const saveCredit = (): void => {
    const n = parseStartingCredit(creditText)
    if (n === null) { setCreditError(true); return }
    window.api.exaUsageSetCredit(n).then((s) => { setAdding(false); show(s) }).catch(console.error)
  }
  const removeCredit = (): void => {
    if (!credit) { setAdding(false); setCreditText(''); setCreditError(false); return }
    window.api.exaUsageSetCredit(null).then(show).catch(console.error)
  }
  const reset = (): void => {
    window.api.exaUsageReset().then((s) => { setConfirming(false); show(s) }).catch(console.error)
  }

  const creditRow = (
    <div className="flex gap-2 items-center flex-wrap">
      <span className="text-xs text-content-muted">Starting credit</span>
      <label className="flex items-center gap-1.5 h-[30px] rounded-lg bg-[#0c0c0c] border-[0.5px] border-white/[0.09] px-2.5 font-mono text-xs text-white/60">
        $<input
          inputMode="decimal" aria-label="Starting credit in dollars" value={creditText}
          onChange={(e) => { setCreditText(e.target.value); setCreditError(false) }}
          onKeyDown={(e) => { if (e.key === 'Enter') saveCredit() }}
          className="bg-transparent border-0 text-white/90 font-mono text-xs w-[76px] outline-none"
        />
      </label>
      <button className={btn} onClick={saveCredit}>Update</button>
      <button className={lnk} onClick={removeCredit}>{credit ? 'Remove' : 'Cancel'}</button>
      {creditError && <span className="text-[11px] text-red-400 w-full" role="alert">Enter an amount above $0.</span>}
    </div>
  )

  let estimate = null
  if (credit) {
    const e = exaCreditEstimate(credit, u.allTime.usd)
    estimate = (
      <div className={cn(box, 'p-3 flex flex-col gap-2')} data-testid="usage-estimate">
        <div className="flex justify-between items-baseline gap-2.5 flex-wrap">
          <span className="font-mono text-base font-medium text-white">
            ≈ {formatUsd(e.left)}<small className="font-mono text-[11px] font-normal text-content-muted ml-1.5">of {formatUsd(credit.usd)} starting credit</small>
          </span>
          <span className="font-mono text-[10px] font-medium rounded-[5px] px-[7px] py-px border-[0.5px] border-[#7aa2f7]/40 text-[#7aa2f7]">estimate</span>
        </div>
        <div className="h-1.5 rounded-full bg-white/[0.07] overflow-hidden" role="progressbar" aria-label="Estimated credit left"
          aria-valuenow={Math.round(e.pct)} aria-valuemin={0} aria-valuemax={100} data-level={e.level}>
          <b className={cn('block h-full rounded-full transition-[width] duration-300',
            e.level === 'out' ? 'bg-[#e53935]' : e.level === 'low' ? 'bg-[#f59e0b]' : 'bg-[#10b981]')} style={{ width: `${e.pct}%` }} />
        </div>
        <p className={hint}>Starting credit minus spend recorded by this app since you entered it. Other tools using the same key are not counted, so check the dashboard for the exact balance.</p>
        {creditRow}
      </div>
    )
  } else if (adding) {
    estimate = <div className={cn(box, 'p-3 flex flex-col gap-2')} data-testid="usage-estimate">{creditRow}</div>
  } else {
    estimate = (
      <div className="flex gap-2 items-center flex-wrap">
        <button className={btn} onClick={() => setAdding(true)}>Add starting credit</button>
        <span className={cn(hint, 'flex-1 min-w-[200px]')}>Optional. Enter what you started with to see an estimate of what is left. Exa does not expose the balance through its API.</span>
      </div>
    )
  }

  return (
    <div className="px-5 pt-4 pb-[18px] border-t border-white/[0.05] flex flex-col gap-3 min-w-0" data-testid="exa-usage">
      <div className="flex justify-between items-center gap-2.5 flex-wrap">
        <b className="text-[13px] font-medium text-white">Usage<span className="ml-1.5 align-middle font-mono text-[9px] font-medium text-[#e53935] border-[0.5px] border-[#e53935]/60 rounded-[3px] px-1">NEW</span></b>
        <span className="font-mono text-[10.5px] text-content-muted">spend recorded by Desktop Intelligence, this device only</span>
      </div>

      {u.outOfCredits && (
        <div role="alert" className="flex gap-2.5 items-start rounded-[10px] px-3 py-2.5 bg-[#e53935]/[0.08] border-[0.5px] border-[#e53935]/40 text-[#f0928e] text-xs">
          <span aria-hidden="true">●</span>
          <span><b className="font-medium text-[#f7b0ac]">Exa says you are out of credits.</b> Searches fail until you add credits or switch to Brave. <DashLink className="text-[#f7b0ac] underline" /></span>
        </div>
      )}

      {empty ? (
        <div className={cn(box, 'border-dashed p-3.5 flex flex-col gap-1.5 items-start')} data-testid="usage-empty">
          <b className="text-[13px] font-medium text-white/90">No Exa searches recorded yet</b>
          <span className="text-xs text-content-muted">Today, 30-day and all-time spend will appear here after your first search. The exact account balance is only visible in the Exa dashboard.</span>
          <DashLink />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-2">
            <Stat k="Today" s={u.today} />
            <Stat k="Last 30 days" s={u.last30} />
            <Stat k="All time" s={u.allTime} />
          </div>
          {u.last30.unreported > 0 && (
            <span className="font-mono text-[10.5px] text-[#f59e0b]" data-testid="usage-unreported">
              {u.last30.unreported} {u.last30.unreported === 1 ? 'search' : 'searches'} in the last 30 days returned no cost and {u.last30.unreported === 1 ? 'is' : 'are'} not included above.
            </span>
          )}
          <Chart daily={u.daily} />
          {!u.outOfCredits && estimate}
          {confirming ? (
            <div className="flex gap-2.5 items-center flex-wrap rounded-[10px] px-3 py-2 bg-[#e53935]/[0.06] border-[0.5px] border-[#e53935]/35 text-xs text-white/60" data-testid="usage-confirm">
              <span>Clear all recorded usage on this device? This cannot be undone.</span>
              <span className="flex gap-2">
                <button className="text-[11px] font-medium rounded-lg px-3 py-1.5 bg-[#991b1b] hover:bg-[#b91c1c] text-white" onClick={reset}>Clear usage</button>
                <button className={btn} onClick={() => setConfirming(false)}>Cancel</button>
              </span>
            </div>
          ) : (
            <div className="flex justify-between gap-2.5 flex-wrap items-center border-t border-white/[0.05] pt-3">
              <DashLink />
              <button className={cn(lnk, 'hover:text-[#e53935]')} onClick={() => setConfirming(true)}>Reset usage</button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
