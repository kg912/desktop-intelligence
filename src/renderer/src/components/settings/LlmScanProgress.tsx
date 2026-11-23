import { REVIEWER_NOTE_FILE, type LlmPreflight, type SkillScanProgress } from '../../../../shared/skills'
import { kb } from './screenerUi'
import { LocalityChip } from './LayerCards'
import { whereSentence } from './LlmScanDialog'

/**
 * Scan with LLM progress (SKILL_SCREENER_SPEC §06, screen 5): one row per file with its state, the per-file failure
 * (the last rung's error, a request failure, a timeout, context too small), the locality in the header, and Cancel.
 * Model text never appears here: errors are the app's own messages and the provider's HTTP message.
 */
export type LlmRows = Record<string, { state: NonNullable<SkillScanProgress['state']>; error?: string }>

export function LlmScanProgress({ pf, rows, queued, contended, onCancel, onShowRaw }: { pf: LlmPreflight; rows: LlmRows; queued: boolean; contended: boolean; onCancel: () => void; onShowRaw: () => void }) {
  const files = [...pf.textFiles.map((f) => ({ path: f.path, bytes: f.bytes, binary: false })), { path: '(bundle)', bytes: 0, binary: false }, { path: REVIEWER_NOTE_FILE, bytes: 0, binary: false }, ...pf.skippedFiles.map((f) => ({ path: f.path, bytes: 0, binary: true }))]
  // The note never fails the scan, so its failure is not a file that "could not be scanned".
  const bad = Object.entries(rows).filter(([f, r]) => r.state === 'unreadable' && f !== REVIEWER_NOTE_FILE)
  return (
    <div className="skp-prog-wrap" data-llm-progress="" role="status" aria-live="polite">
      <div className="skp-ct">
        <span className="skp-why-h">Scan with LLM · {pf.model} · no tools</span>
        <button className="skp-btn" onClick={onCancel}>Cancel scan</button>
      </div>
      <p className="skp-hint"><LocalityChip locality={pf.locality} destination={pf.locality === 'network' ? pf.host : undefined} /> {pf.model} via {pf.providerLabel}. {whereSentence(pf)}</p>
      {queued && <p className="skp-hint" data-queued="">Queued: another skill&apos;s Scan with LLM is running. This one starts when it finishes.</p>}
      {contended && <p className="skp-hint">May be slower while a reply is streaming on the same model.</p>}
      <div className="skp-prog">
        {files.map((f) => {
          const r = f.binary ? { state: 'skipped' as const } : rows[f.path]
          const st = r?.state ?? 'queued'
          return (
            <div key={f.path} className="skp-pr" data-file={f.path} data-state={st}>
              <span className={`skp-cv ${st === 'done' ? 'skp-cv-y' : st === 'unreadable' ? 'skp-cv-bad' : 'skp-cv-n'}`}>{st === 'done' ? '✓' : st === 'unreadable' ? '!' : '–'}</span>
              <span className="skp-mono">{f.path === '(bundle)' ? '(bundle) whole-skill pass' : f.path === REVIEWER_NOTE_FILE ? "Writing reviewer's note" : f.path}</span>
              <span className={`skp-pr-s${st === 'unreadable' ? ' skp-err' : ''}`}>
                {f.path === REVIEWER_NOTE_FILE ? (st === 'running' ? <span className="skp-shim">writing…</span> : st === 'done' ? 'written' : st === 'unreadable' ? `unavailable · ${r?.error ?? 'no reply'} · the scan is kept` : 'waiting')
                  : st === 'skipped' ? 'binary · never sent'
                  : st === 'unreadable' ? `${r?.error ?? 'not scanned'} · not scanned`
                    : st === 'running' ? <span className="skp-shim">reading…{f.bytes ? ` ${kb(f.bytes)}` : ''}</span>
                      : st === 'done' ? `${f.bytes ? `${kb(f.bytes)} · ` : ''}13 checks read` : 'waiting'}
              </span>
            </div>
          )
        })}
      </div>
      {bad.length > 0 && (
        <div className="skp-callout skp-callout-red" data-llm-failed="">
          <span><b>{bad.length} file{bad.length === 1 ? '' : 's'} could not be scanned by the LLM.</b> {bad.map(([f, r]) => `${f}: ${r.error ?? 'not scanned'}`).join('; ')}. {bad.length === 1 ? 'That file is' : 'Those files are'} marked in the Coverage table, and the rating cannot be Low while any file is uncovered. <button className="skp-lk" onClick={onShowRaw}>Show raw reply</button></span>
        </div>
      )}
    </div>
  )
}
