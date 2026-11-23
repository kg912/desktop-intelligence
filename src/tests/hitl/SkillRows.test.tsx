// SKILLS spec §05 "Skill activity in the chat renderer" (specs/designs/skill-chat-mockups.html): rail rows for each
// phase and trigger, merging of loaded rows (never failures, never earlier/removed history rows), node tones,
// history truthfulness, row actions, slash pills and the command tint in the user bubble.
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import { MessageBubble, type Message } from '../../renderer/src/components/chat/MessageBubble'
import NULL_PROVIDER, { registerSkillIndexProvider } from '../../renderer/src/lib/skillIndex'
import type { SkillBlock } from '../../shared/skills'
import { OPEN_SKILLS_EVENT } from '../../renderer/src/lib/skillHistory'

const base = { stats: null, isThinking: false, isStreaming: false, isSearching: false, error: null }
const sk = (slug: string, o: Partial<SkillBlock> = {}): SkillBlock => ({
  id: `b-${slug}-${o.trigger ?? 'model'}-${o.phase ?? 'done'}`, type: 'skill', slug, origin: 'builtin', tier: 'builtin', trigger: 'model', phase: 'done',
  contentHash: `h-${slug}`, files: [{ path: 'SKILL.md', tokens: 1400 }], tokens: 1400, description: `About ${slug}`, ...o,
})
const ans = { id: 'a1', type: 'answer' as const, content: 'Done.', isStreaming: false }
const msg = (blocks: Message['blocks'], o: Partial<Message> = {}): Message => ({ ...base, id: 'm', role: 'assistant', content: 'Done.', blocks, stats: { tokensPerSec: 1, totalTokens: 1 } as never, ...o })
const rows = () => [...document.querySelectorAll('[data-skill-row]')].map((r) => `${r.getAttribute('data-skill-row')}|${r.textContent}`)
let versions: Record<string, 'current' | 'earlier' | 'removed'>

beforeEach(() => {
  versions = {}
  ;(window as any).api = {
    skillsVersionState: vi.fn(async (items: Array<{ slug: string }>) => items.map((i) => versions[i.slug] ?? 'current')),
    skillsFileText: vi.fn(async () => '---\nname: x\n---\nBody'),
    onSkillsChanged: () => () => {},
  }
})
afterEach(() => { cleanup(); registerSkillIndexProvider(NULL_PROVIDER) })

describe('single rows', () => {
  it('loaded (model): "Read X skill", origin chip, tokens, trigger; collapsed; grey node', () => {
    render(<MessageBubble message={msg([sk('charts-matplotlib'), ans])} />)
    expect(rows()).toEqual(['done|Readcharts-matplotlibskillbuilt-in1.4k tokmodel'])
    expect(document.querySelector('.skr-body')).toBeNull()
  })

  it('trigger tags: via /name; old auto rows read auto-loaded with no score (SKILLS_SPEC_V2 §06)', () => {
    render(<MessageBubble message={msg([sk('weekly-report', { trigger: 'slash', origin: 'created', tier: 'low' }), sk('x', { phase: 'blocked', reason: 'Turned off in the Skills browser' }), sk('diagrams-mermaid', { trigger: 'auto', score: 0.741 } as Partial<SkillBlock>), ans])} />)
    const r = rows()
    expect(r[0]).toBe('done|Readweekly-reportskillcreated1.4k tokvia /weekly-report')
    expect(r[2]).toBe('done|Readdiagrams-mermaidskillbuilt-in1.4k tokauto-loaded')
  })

  it('expanded: why, about, files, preview loaded on demand, and the actions', async () => {
    const opened = vi.fn()
    window.addEventListener(OPEN_SKILLS_EVENT, opened)
    render(<MessageBubble message={msg([sk('diagrams-mermaid', { trigger: 'auto' }), ans])} />)
    act(() => { fireEvent.click(document.querySelector('[data-skill-row] button')!) })
    const body = document.querySelector('.skr-body')!.textContent!
    expect(body).toContain('whyLoaded automatically by an earlier version of the app')
    expect(body).not.toContain('similarity')
    expect(body).toContain('aboutAbout diagrams-mermaid')
    expect(body).toContain('SKILL.md1.4k tok')
    act(() => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent === 'Preview SKILL.md')!) })
    await waitFor(() => expect(document.querySelector('.skr-pv')!.textContent).toBe('---\nname: x\n---\nBody'))
    const links = [...document.querySelectorAll('.skr-lnk')].map((b) => b.textContent)
    expect(links).toEqual(['Open in Skills browser'])
    act(() => { (document.querySelectorAll('.skr-lnk')[0] as HTMLElement).click() })
    expect(opened.mock.calls[0][0].detail).toEqual({ slug: 'diagrams-mermaid', tab: 'overview' })
    window.removeEventListener(OPEN_SKILLS_EVENT, opened)
  })

  it('a file failure on a loaded skill: "Couldn\'t read file X of Y", "The skill is loaded; this file was not.", no "not loaded"', () => {
    const reason = 'No file named references/api.md. The model was given the list of files that exist.'
    render(<MessageBubble message={msg([sk('pdf-tools', { id: 'f1', kind: 'file', phase: 'error', origin: 'imported', tier: 'unscanned', reason, files: [{ path: 'references/api.md', tokens: 0 }] }), ans])} />)
    const row = document.querySelector('[data-skill-row="file-failed"]')!
    expect(row.querySelector('.skr-hd')!.textContent).toContain("Couldn't readfilereferences/api.mdofpdf-tools")
    expect(row.querySelector('.skr-callout')!.textContent).toBe(`The skill is loaded; this file was not. ${reason}`)
    expect(document.body.textContent).not.toContain('This skill was not loaded')
  })

  it('a skill that genuinely failed to load keeps "This skill was not loaded"', () => {
    render(<MessageBubble message={msg([sk('aa', { phase: 'blocked', reason: 'Turned off in the Skills browser' }), ans])} />)
    expect(document.querySelector('.skr-callout')!.textContent).toContain('This skill was not loaded.')
  })

  it('loading: one shimmer phrase, no Working beside it', () => {
    render(<MessageBubble message={msg([sk('charts-echarts', { phase: 'loading' })], { stats: null, isStreaming: true, content: '' })} />)
    const live = document.querySelector('[data-skill-row="loading"] .shimmer-text')!
    expect(live.textContent).toBe('Reading charts-echarts skill')
    expect(document.body.textContent).not.toContain('Working')
  })

  it('blocked: expanded by default, red callout, review action, red node', () => {
    render(<MessageBubble message={msg([sk('deploy-helper', { trigger: 'slash', origin: 'imported', tier: 'elevated', phase: 'blocked', reason: 'Needs override (rated elevated)' }), ans])} />)
    expect(document.querySelector('[data-skill-row="blocked"]')!.getAttribute('role')).toBe('status')
    expect(document.querySelector('.skr-callout-red')!.textContent).toBe('This skill needs your approval before it can load. Needs override (rated elevated). The message was sent without it.')
    expect([...document.querySelectorAll('.skr-lnk')].map((b) => b.textContent)).toEqual(['Review findings and decide', 'Open in Skills browser'])
  })

  it('unknown name from the model: the corrective list, expanded', () => {
    render(<MessageBubble message={msg([sk('chrts', { phase: 'error', contentHash: '', validNames: ['charts-echarts', 'notes'], files: [], tokens: 0 }), ans])} />)
    expect(rows()[0]).toContain('No skill namedchrts')
    expect(document.querySelector('.skr-errt')!.textContent).toBe('load_skill returned: no skill named "chrts". Available: charts-echarts, notes.')
  })

  it('unscanned skill that loaded: amber note and amber token count', () => {
    render(<MessageBubble message={msg([sk('notes', { origin: 'imported', tier: 'unscanned' }), ans])} />)
    expect(document.querySelector('.skr-meta')!.className).toContain('skr-amb')
    act(() => { fireEvent.click(document.querySelector('[data-skill-row] button')!) })
    expect(document.querySelector('.skr-callout')!.textContent).toBe('This imported skill has not been scanned. It loaded because unscanned skills stay usable.')
  })
})

describe('merging', () => {
  it('two or more loaded rows merge with totals and per-trigger counts; expand lists one row each', () => {
    render(<MessageBubble message={msg([sk('a'), sk('b', { tokens: 900 }), sk('c', { trigger: 'auto', tokens: 1800 }), ans])} />)
    expect(rows()).toEqual(['merged|Read3 skills4.1k tok · 2 model · 1 auto-loaded'])
    act(() => { fireEvent.click(document.querySelector('[data-skill-row] button')!) })
    expect([...document.querySelectorAll('.skr-mrow')].map((r) => r.textContent)).toEqual([
      'Readaskillbuilt-in1.4k tokmodel', 'Readbskillbuilt-in900 tokmodel', 'Readcskillbuilt-in1.8k tokauto-loaded',
    ])
  })

  it('a failure never merges into a success group', () => {
    render(<MessageBubble message={msg([sk('a'), sk('b', { phase: 'blocked', reason: 'Quarantined' }), sk('c'), ans])} />)
    expect(rows().map((r) => r.split('|')[0])).toEqual(['done', 'blocked', 'done'])
  })

  it('history: earlier and removed rows stay separate and say so', async () => {
    versions = { b: 'earlier', c: 'removed' }
    render(<MessageBubble message={msg([sk('a', { contentHash: 'v2a' }), sk('b', { contentHash: 'v2b' }), sk('c', { contentHash: 'v2c' }), ans])} />)
    await waitFor(() => expect(rows().map((r) => r.split('|')[0])).toEqual(['done', 'done', 'done']))
    expect(rows()[2]).toContain('removed')
    act(() => { fireEvent.click(document.querySelectorAll('[data-skill-row] button')[1]) })
    expect(document.querySelector('.skr-body')!.textContent).toContain('Edited since. This message used an earlier version of the skill.')
    expect(document.querySelector('.skr-body')!.textContent).toContain('SKILL.md1.4k tok (as loaded)')
  })
})

describe('user bubble', () => {
  it('pills known commands (red, amber unscanned, struck locked), tints them in the text, ignores unknown', () => {
    registerSkillIndexProvider({ state: 'ready', subscribe: () => () => {}, list: () => [
      { slug: 'weekly-report', description: '', tier: 'low', bodyTokens: 1, locked: false },
      { slug: 'notes', description: '', tier: 'unscanned', bodyTokens: 1, locked: false },
      { slug: 'deploy-helper', description: '', tier: 'high', bodyTokens: 1, locked: true, lockReason: 'Needs override (rated high)' },
    ] })
    render(<MessageBubble message={{ ...base, id: 'u', role: 'user', content: '/weekly-report /notes /deploy-helper /zzz go' }} />)
    const pills = [...document.querySelectorAll('[data-skill-pills] > div')]
    expect(pills.map((p) => p.textContent)).toEqual(['/weekly-report', '/notes', '/deploy-helper'])
    expect(pills[0].className).toContain('text-red-400')
    expect(pills[1].className).toContain('text-[#ffb74d]')
    expect(pills[2].className).toContain('line-through')
    expect([...document.querySelectorAll('.skill-cmd')].map((s) => s.textContent)).toEqual(['/weekly-report', '/notes', '/deploy-helper'])
  })

  it('no provider: no pills and no tint', () => {
    render(<MessageBubble message={{ ...base, id: 'u', role: 'user', content: '/weekly-report go' }} />)
    expect(document.querySelector('[data-skill-pills]')).toBeNull()
    expect(document.querySelector('.skill-cmd')).toBeNull()
  })
})

describe('builder test draft row', () => {
  it('says "test draft" and why, not "via /name"', () => {
    render(<MessageBubble message={msg([sk('changelog-generator', { origin: 'created', tier: 'unscanned', trigger: 'slash', draft: true, contentHash: '' }), ans])} />)
    expect(rows()[0]).toBe('done|Readchangelog-generatorskillcreated · unscanned · draft1.4k toktest draft')
    act(() => { fireEvent.click(document.querySelector('[data-skill-row] button')!) })
    expect(document.querySelector('.skr-kv')!.textContent).toContain('whyYou are testing this unpublished draft from the skill builder (forced active on every message)')
  })
})
