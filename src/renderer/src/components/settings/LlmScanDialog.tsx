import { useState } from 'react'
import type { LlmPreflight } from '../../../../shared/skills'
import { LocalityChip } from './LayerCards'

/**
 * Scan with LLM dialog (SKILL_SCREENER_SPEC §06, §08, screen 4), built from the preflight: the file list and counts
 * come from the same function that builds the requests. The two lists and the caution are fixed copy; the box under
 * them is chosen by locality and names the provider and address. "Don't ask again" exists only for this machine.
 */
export function whereSentence(pf: LlmPreflight): string {
  if (pf.locality === 'this-machine') return 'The text stays on this machine. Nothing is sent to any server.'
  if (pf.locality === 'network') return `The skill's text is sent to another computer on your network (${pf.host ?? pf.destination}). Nothing is sent over the internet by this app.`
  return `The skill's text files leave this machine: they are sent to ${pf.destination} for this one scan. Binary files are never sent.`
}

export function LlmScanDialog({ slug, pf, onRun, onClose }: { slug: string; pf: LlmPreflight; onRun: (rememberThisMachine: boolean) => void; onClose: () => void }) {
  const [remember, setRemember] = useState(false)
  const at = pf.locality !== 'remote' && pf.host ? ` at ${pf.host}` : ''
  return (
    <div className="skp-modal" role="dialog" aria-modal="true" aria-label={`Scan ${slug} with your active model`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="skp-modal-card" data-llm-dialog={pf.locality}>
        <div className="skp-pad">
          <div className="skp-name">Scan {slug} with your active model</div>
          <p className="skp-hint skp-mt6">A plain one-shot request to the model you are chatting with. The skill&apos;s files are sent as quoted text, and the model answers a fixed checklist as structured data.</p>
          <div className="skp-two">
            <div className="skp-col">
              <div className="skp-why-h">What it does</div>
              <ul>
                <li>Sends each text file as quoted data, in turn</li>
                <li>Asks the same 13 questions Jev asks, each answered as a probability</li>
                <li>Requires structured JSON back and validates it</li>
                <li>Checks every quoted line against the real file</li>
              </ul>
            </div>
            <div className="skp-col skp-col-no">
              <div className="skp-why-h">What it cannot do</div>
              <ul>
                <li>No tools, no web, no file access beyond this skill</li>
                <li>Not run in the agent loop or the chat</li>
                <li>Does not load or follow the skill</li>
                <li>No app prompt, memory or conversation sent</li>
              </ul>
            </div>
          </div>
          <div className={`skp-where${pf.locality === 'remote' ? ' skp-where-cloud' : ''}`} data-where={pf.locality}>
            <LocalityChip locality={pf.locality} destination={pf.locality === 'network' ? pf.host : undefined} /> <b>{pf.model} via {pf.providerLabel}{at}.</b> {whereSentence(pf)}
          </div>
          {pf.locality === 'this-machine'
            ? <label className="skp-chk"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Don&apos;t ask again for models on this machine</label>
            : <p className="skp-hint">Asks every time: Settings → Skills → &quot;Ask before sending text off this machine&quot;</p>}
          <p className="skp-mono skp-sub skp-mt6" data-preflight-counts="">
            {pf.textFiles.length} text file{pf.textFiles.length === 1 ? '' : 's'} · about {pf.tokensIn.toLocaleString()} tokens in · {pf.requests} request{pf.requests === 1 ? '' : 's'}{pf.skippedFiles.length ? ` · ${pf.skippedFiles.length} binary file${pf.skippedFiles.length === 1 ? '' : 's'} never sent` : ''}
          </p>
          <p className="skp-desc skp-mt6"><b>Read this before trusting a clean result.</b> A model reading hostile text can be influenced by it, even with no tools. So this scan can raise a rating and add findings, but it never lowers one, and every quoted line is verified against the file. A clean result means &quot;this model saw nothing&quot;, not &quot;safe&quot;. Small models are weaker scanners than large ones.</p>
          <div className="skp-btns">
            <button className="skp-btn" onClick={onClose}>Cancel</button>
            <button className="skp-btn skp-btn-red" onClick={() => onRun(remember)}>Scan with LLM</button>
          </div>
        </div>
      </div>
    </div>
  )
}
