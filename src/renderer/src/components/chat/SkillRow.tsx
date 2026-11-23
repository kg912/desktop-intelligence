import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { fmtTokens, tierTone, type RiskTier, type SkillBlock, type SkillOrigin } from '../../../../shared/skills'
import { openSkillsBrowser, useSkillVersion } from '../../lib/skillHistory'
import './skillRow.css'

/**
 * Skill steps on the assistant rail (SKILLS spec §05, specs/designs/skill-chat-mockups.html). Wording follows the
 * spec and the user's brief: "Reading X skill" (one shimmer phrase) → "Read X skill"; "Couldn't read X skill";
 * "No skill named X"; merged "Read N skills". Static markup, no timers but the shared shimmer, no layout reads.
 */

const ORIGIN: Record<SkillOrigin, string> = { builtin: 'built-in', created: 'created', imported: 'imported' }
const DOT: Record<'grey' | 'amber' | 'red', string> = { grey: '#9e9e9e', amber: '#ffb74d', red: '#ff8a65' }

export function triggerTag(b: SkillBlock): string {
  if (b.draft) return 'test draft'
  return b.trigger === 'slash' ? `via /${b.slug}` : b.trigger === 'auto' ? 'auto-loaded' : 'model'
}

/** Node tone for the rail gutter: red for blocked/failed, amber for an unscanned or moderate skill that loaded. */
export function skillNodeTone(blocks: SkillBlock[]): 'grey' | 'amber' | 'red' {
  if (blocks.some((b) => b.phase === 'blocked' || b.phase === 'error')) return 'red'
  if (blocks.some((b) => b.phase === 'done' && tierTone(b.tier) === 'amber')) return 'amber'
  return 'grey'
}

/** D4 (SKILL_SCREENER_SPEC §03): a skill with a rating that needs an override only loads with one. */
const approvedLoad = (b: SkillBlock): boolean => b.phase === 'done' && (b.tier === 'moderate' || b.tier === 'elevated' || b.tier === 'high' || b.tier === 'review')

function OriginChip({ origin, tier, extra, approved }: { origin: SkillOrigin; tier: RiskTier; extra?: string; approved?: boolean }) {
  const label = [ORIGIN[origin], tier !== 'builtin' && tier !== 'low' ? (tier === 'review' ? 'needs review' : tier) : null, approved ? 'approved' : null, extra].filter(Boolean).join(' · ')
  return <span className="skr-chip"><i style={{ background: DOT[tierTone(tier)] }} aria-hidden="true" />{label}</span>
}

const Chev = ({ open }: { open: boolean }) => <ChevronRight className={`skr-chev${open ? ' skr-open' : ''}`} aria-hidden="true" />

function why(b: SkillBlock): string {
  if (b.draft) return 'You are testing this unpublished draft from the skill builder (forced active on every message)'
  if (b.trigger === 'slash') return `You typed /${b.slug} (the command was removed from the text the model saw)`
  if (b.trigger === 'auto') return 'Loaded automatically by an earlier version of the app'
  return 'The model requested it (load_skill)'
}

function Preview({ slug, current }: { slug: string; current: boolean }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    if (!open || !current || text !== null) return
    window.api.skillsFileText(slug, 'SKILL.md').then((t) => setText(t ?? '')).catch(() => setText(''))
  }, [open, current, slug, text])
  return (
    <div>
      <button className="skr-prevtog" onClick={() => setOpen(!open)} aria-expanded={open}>Preview SKILL.md</button>
      {open && <pre className="skr-pv">{current ? (text ?? '…') : '(the text that was actually loaded is not kept; only its hash)'}</pre>}
    </div>
  )
}

function Actions({ b, review }: { b: SkillBlock; review?: boolean }) {
  return (
    <div className="skr-acts">
      {b.phase === 'done' && b.tier === 'unscanned' && <button className="skr-lnk" onClick={() => openSkillsBrowser(b.slug, 'security')}>Scan now</button>}
      {review && <button className="skr-lnk skr-red" onClick={() => openSkillsBrowser(b.slug, 'security')}>Review findings and decide</button>}
      <button className="skr-lnk" onClick={() => openSkillsBrowser(b.slug)}>Open in Skills browser</button>
    </div>
  )
}

export function SkillRow({ block: b, expanded, onToggle }: { block: SkillBlock; expanded?: boolean; onToggle?: () => void }) {
  const failed = b.phase === 'blocked' || b.phase === 'error'
  const [local, setLocal] = useState(failed)
  const open = expanded ?? local
  const toggle = onToggle ?? (() => setLocal(!local))
  const version = useSkillVersion(b)

  if (b.phase === 'loading') {
    return <div className="skr skr-loading" data-skill-row="loading"><span className="shimmer-text skr-live">Reading {b.slug} skill</span></div>
  }

  if (b.phase === 'error' && !b.contentHash) {
    return (
      <div className="skr" data-skill-row="unknown" role="status" aria-live="polite">
        <button className="skr-hd" aria-expanded={open} onClick={toggle}>
          <span className="skr-k skr-err">No skill named</span><span className="skr-nm skr-dim">{b.slug}</span><Chev open={open} />
        </button>
        {open && (
          <div className="skr-body">
            <p className="skr-errt"><b>load_skill</b> returned: no skill named "{b.slug}". Available: {(b.validNames ?? []).join(', ') || '(none)'}.</p>
            <p className="skr-errt skr-dim">The model received this list and can retry. Nothing was loaded.</p>
          </div>
        )}
      </div>
    )
  }

  // One bundled file of a skill that is loaded (load_skill with `file`): the skill stays loaded whatever happens here.
  const file = b.kind === 'file' ? b.files[0]?.path : undefined
  const subject = file !== undefined
    ? <><span className="skr-k">file</span><span className="skr-nm">{file}</span><span className="skr-k">of</span><span className="skr-nm">{b.slug}</span></>
    : <><span className="skr-nm">{b.slug}</span><span className="skr-k">skill</span></>

  if (failed && file !== undefined) {
    return (
      <div className="skr" data-skill-row="file-failed" role="status" aria-live="polite">
        <button className="skr-hd" aria-expanded={open} onClick={toggle}>
          <span className="skr-k">Couldn't read</span>{subject}
          <OriginChip origin={b.origin} tier={b.tier} approved={approvedLoad(b)} /><Chev open={open} /><span className="skr-chip skr-tag">{triggerTag(b)}</span>
        </button>
        {open && (
          <div className="skr-body">
            <div className="skr-callout skr-callout-red"><b>The skill is loaded; this file was not.</b> {b.reason}</div>
            <Actions b={b} />
          </div>
        )}
      </div>
    )
  }

  if (failed) {
    const review = /override|review/i.test(b.reason ?? '')
    return (
      <div className="skr" data-skill-row="blocked" role="status" aria-live="polite">
        <button className="skr-hd" aria-expanded={open} onClick={toggle}>
          <span className="skr-k">Couldn't read</span><span className="skr-nm">{b.slug}</span><span className="skr-k">skill</span>
          <OriginChip origin={b.origin} tier={b.tier} approved={approvedLoad(b)} /><Chev open={open} /><span className="skr-chip skr-tag">{triggerTag(b)}</span>
        </button>
        {open && (
          <div className="skr-body">
            <div className="skr-callout skr-callout-red">
              <b>{review ? 'This skill needs your approval before it can load.' : 'This skill was not loaded.'}</b> {b.reason}. {b.trigger === 'slash' ? 'The message was sent without it.' : 'The model was told and answered without it.'}
            </div>
            <Actions b={b} review={review} />
          </div>
        )}
      </div>
    )
  }

  const removed = version === 'removed'
  const amber = tierTone(b.tier) === 'amber'
  return (
    <div className="skr" data-skill-row="done">
      <button className="skr-hd" aria-expanded={open} onClick={toggle}>
        <span className={`skr-k${removed ? ' skr-dim' : ''}`}>Read</span>
        {file !== undefined ? <>
          <span className={`skr-k${removed ? ' skr-dim' : ''}`}>file</span><span className="skr-nm">{file}</span><span className={`skr-k${removed ? ' skr-dim' : ''}`}>of</span>
          <span className={`skr-nm${removed ? ' skr-gone' : ''}`}>{b.slug}</span>
        </> : <>
          <span className={`skr-nm${removed ? ' skr-gone' : ''}`}>{b.slug}</span>
          <span className={`skr-k${removed ? ' skr-dim' : ''}`}>skill</span>
        </>}
        {removed ? <span className="skr-chip skr-tag">removed</span> : <OriginChip origin={b.origin} tier={b.tier} approved={approvedLoad(b)} extra={b.draft ? 'draft' : undefined} />}
        <Chev open={open} />
        <span className={`skr-meta${amber ? ' skr-amb' : ''}`}>{fmtTokens(b.tokens)} tok</span>
        <span className="skr-chip skr-tag">{triggerTag(b)}</span>
      </button>
      {open && (
        <div className="skr-body">
          {removed ? (
            <p className="skr-errt skr-dim">This skill has been deleted. It is shown because it was used in this message.</p>
          ) : (
            <>
              {amber && (
                <div className="skr-callout">
                  <b>{b.tier === 'unscanned' ? `This ${ORIGIN[b.origin]} skill has not been scanned.` : `Rated ${b.tier}.`}</b>{' '}
                  {b.tier === 'unscanned' ? 'It loaded because unscanned skills stay usable.' : 'It loaded with your override.'}
                </div>
              )}
              <dl className="skr-kv">
                <dt>why</dt><dd>{why(b)}</dd>
                {b.description && <><dt>about</dt><dd>{b.description}</dd></>}
                {version === 'earlier' && <><dt>version</dt><dd>content changed since this message (loaded {b.contentHash.slice(0, 4)}…)</dd></>}
              </dl>
              <ul className="skr-files">
                {b.files.map((f) => <li key={f.path}><span>{f.path}</span><span>{fmtTokens(f.tokens)} tok{version === 'earlier' ? ' (as loaded)' : ''}</span></li>)}
              </ul>
              {version === 'earlier' && <div className="skr-callout skr-mb"><b>Edited since.</b> This message used an earlier version of the skill.</div>}
              <Preview slug={b.slug} current={version === 'current'} />
              <Actions b={b} />
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** Two or more consecutive loaded skills: "Read 3 skills · 4.1k tok · 2 model · 1 slash" (§05 "Several skills"). */
export function MergedSkillGroup({ blocks, expanded, onToggle }: { blocks: SkillBlock[]; expanded?: boolean; onToggle?: () => void }) {
  const [local, setLocal] = useState(false)
  const open = expanded ?? local
  const total = blocks.reduce((n, b) => n + b.tokens, 0)
  const counts = (['slash', 'model', 'auto'] as const)
    .map((t) => [t, blocks.filter((b) => b.trigger === t).length] as const)
    .filter(([, n]) => n > 0)
    .map(([t, n]) => `${n} ${t === 'auto' ? 'auto-loaded' : t}`)
  return (
    <div className="skr" data-skill-row="merged">
      <button className="skr-hd" aria-expanded={open} onClick={onToggle ?? (() => setLocal(!local))}>
        <span className="skr-k">Read</span><span className="skr-nm">{blocks.length} skills</span><Chev open={open} />
        <span className="skr-meta">{fmtTokens(total)} tok · {counts.join(' · ')}</span>
      </button>
      {open && (
        <div className="skr-body">
          {blocks.map((b) => (
            <div key={b.id} className="skr-mrow">
              <div className="skr-hd skr-static">
                <span className="skr-k">Read</span><span className="skr-nm">{b.slug}</span><span className="skr-k">skill</span>
                <OriginChip origin={b.origin} tier={b.tier} approved={approvedLoad(b)} /><span className="skr-meta">{fmtTokens(b.tokens)} tok</span><span className="skr-chip skr-tag">{triggerTag(b)}</span>
              </div>
            </div>
          ))}
          <div className="skr-acts">
            <button className="skr-lnk" onClick={() => openSkillsBrowser(blocks[0].slug)}>Open in Skills browser</button>
          </div>
        </div>
      )}
    </div>
  )
}
