/**
 * SystemPromptService unit tests
 *
 * Guards the base system prompt that is prepended to every LM Studio request.
 * These tests prevent accidental removal of capability hints that the model
 * needs in order to use the app's native rendering features.
 *
 * Critical invariants:
 *   1. BASE_SYSTEM_PROMPT is a non-empty string
 *   2. It contains the word "mermaid" (case-insensitive) — model must know the app
 *      renders Mermaid diagrams so it stops generating ASCII art flowcharts
 *   3. It names the backtick-fenced ```mermaid code block syntax
 *   4. It lists the core Mermaid diagram types the model should use
 *   5. It mentions KaTeX / LaTeX support so the model uses $...$ for math
 *   6. It does NOT mention ASCII art as an acceptable fallback (we explicitly
 *      want the model to stop using it)
 *   7. It fits within a reasonable token budget — base prompt must not consume
 *      an unreasonable share of the context window
 */

import { describe, it, expect } from 'vitest'
import { BASE_SYSTEM_PROMPT, currentDateTimeLine } from '../SystemPromptService'

/** Soft character-count ceiling for the base system prompt.
 *  Update this constant (and the comment below) whenever the limit is
 *  intentionally raised — keeps the test name and assertion in sync. */
// Raised 11_000 -> 13_000 when the bc chart-styling block was merged into charts-matplotlib (BASE = 12_538).
const MAX_PROMPT_CHARS = 13_000

describe('BASE_SYSTEM_PROMPT', () => {
  it('is a non-empty string', () => {
    expect(typeof BASE_SYSTEM_PROMPT).toBe('string')
    expect(BASE_SYSTEM_PROMPT.length).toBeGreaterThan(0)
  })

  it('mentions mermaid (case-insensitive)', () => {
    expect(BASE_SYSTEM_PROMPT.toLowerCase()).toContain('mermaid')
  })

  it('includes the ```mermaid fenced code block syntax hint', () => {
    expect(BASE_SYSTEM_PROMPT).toContain('```mermaid')
  })

  it('mentions flowchart as a supported diagram type', () => {
    expect(BASE_SYSTEM_PROMPT).toContain('flowchart')
  })

  it('mentions sequenceDiagram as a supported diagram type', () => {
    expect(BASE_SYSTEM_PROMPT.toLowerCase()).toContain('sequencediagram')
  })

  it('mentions pie chart as a supported diagram type', () => {
    expect(BASE_SYSTEM_PROMPT.toLowerCase()).toContain('pie')
  })

  it('mentions KaTeX or LaTeX for math rendering', () => {
    const lower = BASE_SYSTEM_PROMPT.toLowerCase()
    expect(lower.includes('katex') || lower.includes('latex')).toBe(true)
  })

  it('includes the LaTeX inline math syntax hint ($...$)', () => {
    expect(BASE_SYSTEM_PROMPT).toContain('$...$')
  })

  it('mentions SVG rendering so the model knows diagrams are visual', () => {
    expect(BASE_SYSTEM_PROMPT.toLowerCase()).toContain('svg')
  })

  it('does NOT instruct the model to use ASCII art as a fallback', () => {
    // The model should be told to AVOID ASCII art, not use it as a fallback.
    // It's OK to MENTION ASCII art (to say "instead of ASCII art"), but the
    // phrasing must not suggest it as a recommended fallback strategy.
    const useAscii = /\buse\s+ascii\s+art\b/i.test(BASE_SYSTEM_PROMPT)
    expect(useAscii).toBe(false)
  })

  it('instructs the model to use diagrams judiciously, not for every answer', () => {
    // Guards against the "ALWAYS produce a diagram" mandate that causes the model
    // to force diagrams onto narratives, simple Q&A, and factual answers where
    // prose or a table would be clearer.
    const lower = BASE_SYSTEM_PROMPT.toLowerCase()
    // The prompt should contain discretion language ("only when", "right choice", etc.)
    const hasDiscretion = lower.includes('only when') || lower.includes('right choice') || lower.includes('when a diagram is')
    expect(hasDiscretion).toBe(true)
    // Must NOT contain the old blanket mandate
    const hasMandatoryAlways = /\balways\s+produce\s+a\s+.*mermaid\b/i.test(BASE_SYSTEM_PROMPT)
    expect(hasMandatoryAlways).toBe(false)
  })

  it(`fits within a ~${Math.round(MAX_PROMPT_CHARS / 3.7)}-token budget (≈ ${MAX_PROMPT_CHARS} characters at 3.7 chars/token)`, () => {
    // A base prompt larger than ~1350 tokens wastes context on a 32k-context model.
    // This is a soft guard — update MAX_PROMPT_CHARS above when expanding intentionally.
    // History: 1900 → 2200 (ECharts capability), 2200 → 2400 (axis-type + flowchart
    //   direction syntax rules), 2400 → 3000 (matplotlib renderer added),
    //   3000 → 3500 (THINKING RULE added to suppress CoT leaking outside <think>).
    //   3500 → 4500 (SECURITY RULES block added — prompt-injection defence for document uploads).
    //   4500 → 5000 (SVG rendering capability added).
    //   5000 → 7000 (AGENT LOOP section added — goal/sufficiency check/tool decision/error-recovery
    //               cognitive primitives instilled as model behaviour; built-in renderers
    //               reframed as first-class execution primitives rather than markdown conventions).
    //   7000 → 8500 (get_ticker_price built-in tool added; Python execution rule clarifying
    //               shell/MCP must never be used for Python — use built-in blocks instead).
    //   8500 → 11000 (CHART QUALITY RULES Q1–Q10 added to matplotlib section — concrete code
    //                constraints for readability: spine removal, zero-baseline, label collision
    //                avoidance, accent color defaults, tight_layout padding, conclusion titles).
    expect(BASE_SYSTEM_PROMPT.length).toBeLessThan(MAX_PROMPT_CHARS)
  })

  // ── Diagram syntax rules ──────────────────────────────────────────────

  it('includes the classDiagram relationship syntax rule (--|>)', () => {
    // Guards against the model writing `class ClassName --|>` instead of
    // `ClassName --|> Other`, which causes Mermaid parse errors.
    expect(BASE_SYSTEM_PROMPT).toContain('--|>')
  })

  it('includes the ASCII-only identifier rule', () => {
    // Guards against Greek letters / subscripts / brackets in node names.
    expect(BASE_SYSTEM_PROMPT.toLowerCase()).toContain('ascii')
  })

  it('includes the Gantt-specific rule (no Note over)', () => {
    // `Note over` is sequenceDiagram syntax; using it in a Gantt causes a
    // parse error.  The system prompt must warn the model explicitly.
    expect(BASE_SYSTEM_PROMPT.toLowerCase()).toContain('note over')
  })

  it('mentions echarts plot block for math/ML visualizations', () => {
    // The model must know it can produce interactive charts via ```echarts blocks.
    // Without this hint it falls back to describing plots in prose.
    expect(BASE_SYSTEM_PROMPT.toLowerCase()).toContain('echarts')
  })

  it('mentions matplotlib for complex scientific visualizations', () => {
    // The model must know it can produce matplotlib charts via ```matplotlib blocks.
    // Without this hint it falls back to ASCII art or prose for GMMs, contour plots, etc.
    expect(BASE_SYSTEM_PROMPT.toLowerCase()).toContain('matplotlib')
  })

  it('includes the ```matplotlib fenced code block syntax hint', () => {
    expect(BASE_SYSTEM_PROMPT).toContain('```matplotlib')
  })

  it('explicitly restricts flowchart to software/code — not ML algorithms', () => {
    // K-means, GMM, DBSCAN etc. must route to ECharts, not Mermaid flowcharts.
    // The prompt must contain an explicit "NOT for … ML" restriction on flowchart.
    const lower = BASE_SYSTEM_PROMPT.toLowerCase()
    expect(lower).toContain('not for')
  })

  it('warns about Mermaid reserved-word node IDs (end, start)', () => {
    // Using `end` or `start` as a Mermaid node ID causes a parse error.
    // The model must be warned explicitly.
    const lower = BASE_SYSTEM_PROMPT.toLowerCase()
    expect(lower).toContain('end')
    expect(lower).toContain('reserved')
  })
})

describe('currentDateTimeLine', () => {
  it('formats the date line in the local timezone (same text ChatService has always sent)', () => {
    const tz = process.env.TZ
    process.env.TZ = 'Asia/Singapore'
    try {
      expect(currentDateTimeLine(new Date('2026-10-04T14:38:00Z'))).toBe('Current date and time: Sunday, October 4, 2026, 10:38 PM GMT+8.')
    } finally {
      process.env.TZ = tz
    }
  })
})

describe('BASE_SYSTEM_PROMPT — built-in file access (spec 2.8)', () => {
  it('no longer forbids file system tools in the Python rule (the Python rule stays)', () => {
    expect(BASE_SYSTEM_PROMPT).toContain('Never use shell access or any external MCP to run Python code.')
    expect(BASE_SYSTEM_PROMPT).not.toContain('file system tools')
  })
  it('narrows FAILURE IS DEFINITIVE: file tools follow the FILE ACCESS rules', () => {
    expect(BASE_SYSTEM_PROMPT).toContain(
      'One tool failure ends the tool-call phase unconditionally. File tools (fs_*) are the exception: follow the FILE ACCESS rules.'
    )
  })
})
