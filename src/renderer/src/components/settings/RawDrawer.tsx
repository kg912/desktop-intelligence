import { useEffect, useState } from 'react'
import { LAYER_NAME, type ModelLayer } from '../../../../shared/skills'

/**
 * Raw scan data (SKILL_SCREENER_SPEC §08): collapsed; per layer and per request, the exact request body (no headers,
 * no key) and the exact response text, each with Copy. Read from skill_scan_raw on open.
 */
type Row = { index: number; file: string; request: string; response: string }

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return <button className="skp-lk" onClick={() => { void navigator.clipboard?.writeText(text).then(() => setDone(true)) }}>{done ? 'copied' : 'copy'}</button>
}

export function RawDrawer({ slug, layers, open, onToggle }: { slug: string; layers: ModelLayer[]; open: boolean; onToggle: (o: boolean) => void }) {
  const [rows, setRows] = useState<Partial<Record<ModelLayer, Row[]>>>({})
  const key = layers.join(',')
  useEffect(() => {
    if (!open) return
    let live = true
    Promise.all(layers.map((l) => window.api.skillsScanRaw(slug, l).then((r) => [l, r] as const).catch(() => [l, []] as const)))
      .then((all) => { if (live) setRows(Object.fromEntries(all)) })
    return () => { live = false }
  }, [open, slug, key])
  return (
    <details className="skp-disc" open={open} onToggle={(e) => onToggle((e.target as HTMLDetailsElement).open)} data-raw="">
      <summary className="skp-dh"><span>Raw scan data</span><span>exact prompt · exact response · per layer · copy</span></summary>
      {open && layers.map((l) => (
        <div key={l} className="skp-raw-layer">
          <div className="skp-why-h">{LAYER_NAME[l]}</div>
          {!(rows[l]?.length) && <p className="skp-hint">No raw data is kept for this layer's latest scan (only the three newest scans are kept).</p>}
          {rows[l]?.map((r) => (
            <div key={r.index} className="skp-raw-row">
              <div className="skp-mono skp-sub">request {r.index + 1} · {r.file}</div>
              <div className="skp-raw-h">request body <Copy text={r.request} /></div>
              <pre className="skp-raw">{r.request}</pre>
              <div className="skp-raw-h">response <Copy text={r.response} /></div>
              <pre className="skp-raw">{r.response}</pre>
            </div>
          ))}
        </div>
      ))}
    </details>
  )
}
