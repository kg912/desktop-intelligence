// SKILLS spec §05 slash autocomplete + INPUT_BOX_SPEC §4 phase 4b: popup, keys, accept, locked rows, highlight
// colours, and the standalone state (no provider → nothing changes).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, fireEvent, act, cleanup } from '@testing-library/react'
import { useRef } from 'react'
import { useSignal } from '@preact/signals-react/runtime'
import { InputEditor } from '../../renderer/src/components/layout/InputEditor'
import NULL_PROVIDER, { registerSkillIndexProvider, type SkillCommandInfo } from '../../renderer/src/lib/skillIndex'

vi.mock('@preact/signals-react/runtime', () => {
  const { useState, useRef } = require('react')
  return {
    useSignals: () => {},
    useSignal: (init: any) => {
      const ref = useRef<any>(null)
      const [, forceUpdate] = useState(0)
      if (!ref.current) {
        ref.current = { _val: init, get value() { return this._val }, set value(v) { this._val = v; forceUpdate((x: number) => x + 1) }, peek() { return this._val } }
      }
      return ref.current
    },
  }
})

const ROWS: SkillCommandInfo[] = [
  { slug: 'weekly-report', description: 'Friday update', tier: 'low', bodyTokens: 900, locked: false, lastUsedAt: 9 },
  { slug: 'charts-matplotlib', description: 'Charts', tier: 'builtin', bodyTokens: 1400, locked: false, origin: 'builtin' },
  { slug: 'deploy-helper', description: 'Deploys', tier: 'high', bodyTokens: 300, locked: true, lockReason: 'Needs override (rated high)' },
  { slug: 'notes', description: 'Notes', tier: 'unscanned', bodyTokens: 100, locked: false },
]
const ready = (rows = ROWS) => registerSkillIndexProvider({ state: 'ready', list: () => rows, subscribe: () => () => {} })

const onKey = vi.fn()
let sigRef: { value: string } | null = null
function Harness() {
  const sig = useSignal('')
  sigRef = sig
  const ref = useRef<HTMLTextAreaElement>(null)
  return <div data-input-box=""><InputEditor textareaRef={ref} handleKeyDown={onKey} textAreaSignal={sig} /></div>
}
const ta = () => document.querySelector('textarea') as HTMLTextAreaElement
const pop = () => document.querySelector('[data-skill-popup]')
const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)
const selected = () => document.querySelector('[role="option"][aria-selected="true"]')?.id
const typeTo = (v: string) => act(() => { ta().focus(); fireEvent.change(ta(), { target: { value: v } }); ta().setSelectionRange(v.length, v.length); fireEvent.select(ta()) })
const key = (k: string, o: Record<string, unknown> = {}) => act(() => { fireEvent.keyDown(ta(), { key: k, ...o }) })

afterEach(() => { cleanup(); registerSkillIndexProvider(NULL_PROVIDER); onKey.mockClear() })

describe('standalone (no provider)', () => {
  it('typing "/" opens nothing; placeholder and role unchanged', () => {
    render(<Harness />)
    typeTo('/')
    expect(pop()).toBeNull()
    expect(ta().placeholder).toBe('Message… (Shift+Enter for newline)')
    expect(ta().getAttribute('role')).toBeNull()
  })
})

describe('with skills', () => {
  it('"/" opens the full list immediately, recent first, the first row selected; combobox aria', () => {
    ready()
    render(<Harness />)
    expect(ta().placeholder).toBe('Message… (type / for skills)')
    typeTo('/')
    expect(pop()).not.toBeNull()
    expect(options().map((t) => t!.split(/(?=Friday|Charts|Needs|Notes)/)[0])).toEqual(['/weekly-report', '/charts-matplotlib', '/deploy-helper', '/notes'])
    expect(selected()).toBe('skill-opt-weekly-report')
    expect(ta().getAttribute('role')).toBe('combobox')
    expect(ta().getAttribute('aria-expanded')).toBe('true')
    expect(ta().getAttribute('aria-activedescendant')).toBe('skill-opt-weekly-report')
  })

  it('typing narrows; arrows wrap; Enter accepts with a trailing space and does not reach InputBar', () => {
    ready()
    render(<Harness />)
    typeTo('please /ch')
    expect(options().length).toBe(1)
    typeTo('please /')
    key('ArrowUp')
    expect(selected()).toBe('skill-opt-notes')
    key('ArrowDown')
    expect(selected()).toBe('skill-opt-weekly-report')
    key('Enter')
    expect(sigRef!.value).toBe('please /weekly-report ')
    expect(onKey).not.toHaveBeenCalled()
    expect(pop()).toBeNull()
  })

  it('Tab accepts too; Shift+Enter is left to InputBar (newline)', () => {
    ready()
    render(<Harness />)
    typeTo('/no')
    key('Enter', { shiftKey: true })
    expect(onKey).toHaveBeenCalledTimes(1)
    key('Tab')
    expect(sigRef!.value).toBe('/notes ')
  })

  it('Esc dismisses until the token changes', () => {
    ready()
    render(<Harness />)
    typeTo('/w')
    key('Escape')
    expect(pop()).toBeNull()
    typeTo('/we')
    expect(pop()).not.toBeNull()
  })

  it('no match: the empty message, and Enter sends normally (never traps a path)', () => {
    ready()
    render(<Harness />)
    typeTo('/xyz')
    expect(pop()!.textContent).toContain('No skill named /xyz. Keep typing to send it as text, or create a skill in the Skills browser.')
    key('Enter')
    expect(onKey).toHaveBeenCalledTimes(1)
  })

  it('a path never opens it: /usr/local', () => {
    ready()
    render(<Harness />)
    typeTo('/usr/')
    expect(pop()).toBeNull()
  })

  it('a locked row is dimmed with its reason and can still be inserted', () => {
    ready()
    render(<Harness />)
    typeTo('/dep')
    const row = document.querySelector('#skill-opt-deploy-helper')!
    expect(row.className).toContain('sp-dim')
    expect(row.textContent).toContain('Needs override (rated high)')
    act(() => { fireEvent.click(row) })
    expect(sigRef!.value).toBe('/deploy-helper ')
  })

  it('highlight: known red pill, unscanned amber, locked struck through, unknown neutral', () => {
    ready()
    render(<Harness />)
    typeTo('/weekly-report /notes /deploy-helper /zzz')
    const html = (document.querySelector('[data-ie-mirror]') as HTMLElement).innerHTML
    expect(html).toContain('<span class="ie-sk ie-sk-ok">/weekly-report</span>')
    expect(html).toContain('<span class="ie-sk ie-sk-warn">/notes</span>')
    expect(html).toContain('<span class="ie-sk ie-sk-lock">/deploy-helper</span>')
  })
})
