/**
 * MarkdownRenderer
 *
 * Renders AI markdown responses with:
 *  - react-markdown for structure
 *  - remark-math + rehype-katex for LaTeX ($...$ and $$...$$)
 *  - highlight.js for syntax-highlighted code blocks
 *  - Custom CodeBlock with language badge + copy button
 *  - Mermaid diagram rendering (flowcharts, sequence diagrams, etc.)
 *  - <think>...</think> accordion — model reasoning shown in a
 *    collapsible "Thought Process" disclosure widget
 *
 * Pure logic (parseThinkBlocks, classifyCodeBlock, isValidMermaidSyntax)
 * lives in ../lib/markdownUtils.ts so it can be unit-tested without React.
 */

import 'katex/dist/katex.min.css'

import {
  memo,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  createContext,
  useContext,
  type ComponentPropsWithoutRef
} from 'react'
import { rehypeSkillCommands } from '../../lib/rehypeSkillCommands'
import { sanitizeSvg } from '../../lib/sanitizeSvg'
import { getSkillIndexProvider } from '../../lib/skillIndex'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkMath from 'remark-math'
import remarkGfm from 'remark-gfm'
import rehypeKatex from 'rehype-katex'
import { Check, Copy, Terminal, ChevronRight, GitBranch, BarChart2, LineChart, Shapes } from 'lucide-react'
import { LruMap } from '../../lib/lruMap'
import { ByteLru, stringBytes } from '../../lib/byteLru'
import { createBlobCache } from '../../lib/chartCache'
import * as echarts from 'echarts'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import css from 'highlight.js/lib/languages/css'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import latex from 'highlight.js/lib/languages/latex'
import markdown from 'highlight.js/lib/languages/markdown'
import plaintext from 'highlight.js/lib/languages/plaintext'
import python from 'highlight.js/lib/languages/python'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import mermaid from 'mermaid'
import ReactECharts from 'echarts-for-react'
import { cn } from '../../lib/utils'
import {
  parseThinkBlocks,
  classifyCodeBlock,
  isPlottingPython,
  isValidMermaidSyntax,
  escapeCurrencyDollars,
  prepareUserContent,
  splitMarkdownIntoBlocks,
} from '../../lib/markdownUtils'
import { ChatIdCtx } from '../layout/ChatArea'

/** Slugs the composer's provider lists (empty with no skills framework). */
function knownSkillSlugs(): Set<string> {
  const p = getSkillIndexProvider()
  return new Set(p.state === 'ready' ? p.list().map((x) => x.slug) : [])
}

// ----------------------------------------------------------------
// Mermaid — initialised once at module load.
//
// IMPORTANT: securityLevel MUST be 'loose' in Electron.
//   - 'strict' / 'sandbox' create cross-origin iframes which Electron
//     blocks via CSP.
//   - 'antiscript' pipes SVG through DOMPurify which strips xmlns attrs
//     Mermaid relies on (e.g. foreignObject xmlns), breaking diagrams.
//   - 'loose' injects SVG via innerHTML directly — only mode that works
//     reliably in Electron's renderer.
// ----------------------------------------------------------------

mermaid.initialize({
  startOnLoad:   false,
  securityLevel: 'loose',
  theme:         'dark',
  themeVariables: {
    // ── Backgrounds ──────────────────────────────────────
    background:            '#0f0f0f',
    mainBkg:               '#1e1e1e',
    nodeBkg:               '#1e1e1e',
    secondaryColor:        '#252525',
    tertiaryColor:         '#252525',
    // ── Text — explicit on every role so cScale nodes also inherit ──
    primaryTextColor:      '#f0f0f0',
    secondaryTextColor:    '#f0f0f0',
    tertiaryTextColor:     '#f0f0f0',
    titleColor:            '#f0f0f0',
    nodeTextColor:         '#f0f0f0',
    textColor:             '#f0f0f0',
    // ── Borders / lines ──────────────────────────────────
    primaryBorderColor:    '#444',
    secondaryBorderColor:  '#444',
    tertiaryBorderColor:   '#444',
    clusterBorder:         '#444',
    lineColor:             '#666',
    edgeLabelBackground:   '#1a1a1a',
    // ── Primary accent (dark red) ─────────────────────────
    primaryColor:          '#3d1010',
    // ── Cluster / subgraph ───────────────────────────────
    clusterBkg:            '#181818',
    // ── cScale: mid-dark fills — light enough to look distinct,
    //    dark enough that #f0f0f0 text passes WCAG AA (≥4.5:1).
    cScale0:  '#3d1010',  // dark red
    cScale1:  '#103d10',  // dark green
    cScale2:  '#10103d',  // dark blue
    cScale3:  '#3d3000',  // dark amber
    cScale4:  '#28103d',  // dark purple
    cScale5:  '#003d3d',  // dark teal
    cScale6:  '#3d1c00',  // dark orange
    cScale7:  '#003d22',  // dark cyan-green
    cScale8:  '#3d1025',  // dark rose
    cScale9:  '#1c003d',  // dark indigo
    cScale10: '#003800',  // deep forest
    cScale11: '#3d2c00',  // dark gold
    // ── Sequence diagram ─────────────────────────────────
    actorBkg:              '#1e1e1e',
    actorBorder:           '#444',
    actorTextColor:        '#f0f0f0',
    actorLineColor:        '#666',
    signalColor:           '#a0a0a0',
    signalTextColor:       '#f0f0f0',
    labelBoxBkgColor:      '#1e1e1e',
    labelBoxBorderColor:   '#444',
    labelTextColor:        '#f0f0f0',
    loopTextColor:         '#f0f0f0',
    activationBorderColor: '#8b0000',
    activationBkgColor:    '#3d0000',
    noteBkgColor:          '#222',
    noteBorderColor:       '#444',
    noteTextColor:         '#b0b0b0',
  },
  flowchart: { curve: 'basis', htmlLabels: true },
})

// Monotonically-increasing counter → unique, stable DOM ids per block.
let _mermaidIdCounter = 0

// Only the languages that appear in real chat history (aliases cover ts/tsx,
// js/jsx, md, html, sh, text…). Unknown or missing tags render as plain text;
// highlightAuto ran every grammar on each streamed revision of the block.
for (const [name, lang] of Object.entries({ bash, css, dockerfile, javascript, json, latex, markdown, plaintext, python, sql, typescript, xml, yaml })) {
  hljs.registerLanguage(name, lang)
}

// Cache Map for highlighted HTML to avoid hljs re-run on scroll remounts.
// Capped: streaming adds an entry per revision of a growing code block.
const MB = 1024 * 1024
const HIGHLIGHT_CACHE = new ByteLru<string, string>(8 * MB, stringBytes)

// Module-level caches for chart blocks — prevent re-evaluation on virtualised remounts.
// When a chart scrolls out of view and back in, the component remounts with empty state.
// These caches let each block initialise synchronously from the cached result and skip
// the expensive async work (mermaid.render, JSON parse + ECharts init, IPC to Python).
// Byte-budgeted (specs/chat-renderer-rebuild.md 5.5).
const MERMAID_CACHE    = new ByteLru<string, string>(8 * MB, stringBytes)  // code → responsive SVG
const MERMAID_HEIGHT   = new LruMap<string, number>(500)                   // code → rendered body height (the loading box)
const ECHARTS_CACHE    = new ByteLru<string, Record<string, unknown>>(4 * MB, (o) => stringBytes(JSON.stringify(o)))  // code → processed option
const ECHARTS_POSTER   = new ByteLru<string, string>(8 * MB, stringBytes)  // `${code}@${width}` → SVG poster
const MATPLOTLIB_CACHE = createBlobCache(48 * MB)                          // code → PNG Blob object URL
const SVG_CACHE        = new ByteLru<string, string>(4 * MB, stringBytes)  // code → validated SVG markup
/** Closed answer blocks, parsed once: content → the rendered element tree (5.5). */
const PARSED_CACHE     = new ByteLru<string, { tree: React.ReactElement; bytes: number }>(16 * MB, (v) => v.bytes)


// ----------------------------------------------------------------
// Streaming context
//
// Passing isStreaming via React Context instead of through the
// buildComponents() closure is critical for correctness:
//   - buildComponents() is memoised with NO deps → the Components
//     object is created ONCE per MarkdownRenderer instance and never
//     recreated, so MermaidBlock instances are never remounted.
//   - MermaidBlock reads isStreaming from the context; it updates
//     reactively without losing its rendered SVG state.
// ----------------------------------------------------------------
const StreamingCtx = createContext(false)

// ----------------------------------------------------------------
// SVG post-processing
//
// Mermaid sets explicit pixel width / height on the root <svg>.
// Removing them lets the CSS rules (.diagram-block svg) apply
// max-width:100% / height:auto so diagrams scale to their container.
// ----------------------------------------------------------------
// ----------------------------------------------------------------
// Colour utilities for SVG post-processing
// ----------------------------------------------------------------

/** Parse a 3- or 6-digit hex string → [r, g, b] 0–255. Returns null on bad input. */
function hexToRgb(hex: string): [number, number, number] | null {
  const h = hex.replace('#', '')
  if (h.length === 3) {
    const r = parseInt(h[0] + h[0], 16)
    const g = parseInt(h[1] + h[1], 16)
    const b = parseInt(h[2] + h[2], 16)
    return [r, g, b]
  }
  if (h.length === 6) {
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
    ]
  }
  return null
}

/** WCAG relative luminance of an RGB triplet (0–255 each). */
function luminance([r, g, b]: [number, number, number]): number {
  const toLinear = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
}

/**
 * Convert RGB → HSL. Returns [h 0–360, s 0–1, l 0–1].
 */
function rgbToHsl([r, g, b]: [number, number, number]): [number, number, number] {
  const rr = r / 255, gg = g / 255, bb = b / 255
  const max = Math.max(rr, gg, bb), min = Math.min(rr, gg, bb)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rr) h = ((gg - bb) / d + (gg < bb ? 6 : 0)) / 6
  else if (max === gg) h = ((bb - rr) / d + 2) / 6
  else h = ((rr - gg) / d + 4) / 6
  return [h * 360, s, l]
}

function hslToHex(h: number, s: number, l: number): string {
  const hue2rgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1; if (t > 1) t -= 1
    if (t < 1/6) return p + (q - p) * 6 * t
    if (t < 1/2) return q
    if (t < 2/3) return p + (q - p) * (2/3 - t) * 6
    return p
  }
  const hh = h / 360
  if (s === 0) {
    const v = Math.round(l * 255)
    return '#' + v.toString(16).padStart(2, '0').repeat(3)
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const r = Math.round(hue2rgb(p, q, hh + 1/3) * 255)
  const g = Math.round(hue2rgb(p, q, hh)       * 255)
  const bb = Math.round(hue2rgb(p, q, hh - 1/3) * 255)
  return '#' + [r, g, bb].map(c => c.toString(16).padStart(2, '0')).join('')
}

/**
 * Given a hex fill that has too-high luminance for dark UI, return a
 * dark variant that preserves hue/saturation but clamps lightness to
 * 0.18 max. Also returns the appropriate text color (#f0f0f0 always,
 * since the darkened fill will always be dark).
 */
function darkenFill(hex: string): string {
  const rgb = hexToRgb(hex)
  if (!rgb) return hex
  const [h, s] = rgbToHsl(rgb)
  // Keep saturation (slightly boosted for visibility) but clamp lightness.
  const newL = 0.15
  const newS = Math.min(s * 1.1, 0.85)  // slight boost so colors stay distinct
  return hslToHex(h, newS, newL)
}

/**
 * Post-process Mermaid-rendered SVG:
 * 1. Replace any hex fill color whose luminance > 0.15 with a dark variant
 *    (preserving hue) so node backgrounds are always dark enough for
 *    #f0f0f0 text to be legible.  This handles the case where the model
 *    writes explicit `style fill:#b2dfdb` in the diagram source —
 *    themeVariables cannot override inline style attributes.
 * 2. Wherever a fill was darkened, also force the sibling `color` and
 *    `fill` on descendent text elements to #f0f0f0.
 */
function darkifyFills(svg: string): string {
  // Replace fill= attributes and fill: style properties.
  // We match 3- and 6-digit hex colors only (avoids keywords like 'none',
  // 'transparent', 'white', 'black' getting caught unintentionally —
  // though we do handle 'white' separately below).

  // Step 1: darken fill attributes: fill="#rrggbb"
  let out = svg.replace(/\bfill="(#[0-9a-fA-F]{3,6})"/g, (match, hex) => {
    const rgb = hexToRgb(hex)
    if (!rgb) return match
    if (luminance(rgb) > 0.15) return `fill="${darkenFill(hex)}"`
    return match
  })

  // Step 2: darken fill inside style attributes: style="fill:#rrggbb;..."
  out = out.replace(/\bstyle="([^"]*)"/g, (match, styleContent: string) => {
    const newStyle = styleContent.replace(/\bfill\s*:\s*(#[0-9a-fA-F]{3,6})/g, (m: string, hex: string) => {
      const rgb = hexToRgb(hex)
      if (!rgb) return m
      if (luminance(rgb) > 0.15) return `fill:${darkenFill(hex)}`
      return m
    })
    // Also ensure text color is light wherever a fill was darkened
    return `style="${newStyle}"`
  })

  // Step 3: force all <text> elements to #f0f0f0 fill so node labels are
  // always legible regardless of what the diagram author specified.
  // Mermaid places text as <text fill="#..."> or inside <span> within
  // foreignObject; we target the SVG text elements only.
  out = out.replace(/(<text\b[^>]*?)\bfill="(?!none)[^"]*"/g, '$1fill="#f0f0f0"')

  // Step 4: handle literal 'white' and 'WhiteSmoke' fill values
  out = out.replace(/\bfill="(white|whitesmoke|#fff|#ffffff|#FFFFFF|#FFF)"/gi, 'fill="#1e1e1e"')
  out = out.replace(/\bfill\s*:\s*(white|whitesmoke|#fff|#ffffff|#FFFFFF|#FFF)\b/gi, 'fill:#1e1e1e')

  return out
}

function makeResponsiveSvg(svg: string): string {
  // Replace Mermaid's fixed pixel width with 100% so every diagram
  // fills its card regardless of the SVG's natural content width.
  // Tiny diagrams no longer render at their natural (small) pixel size;
  // large diagrams fill the card and are capped by the container max-height.
  // Remove explicit height — the browser derives it from the viewBox aspect
  // ratio once width is set to 100%.
  const sized = svg
    .replace(/(<svg\b[^>]*?)\s+width="[\d.]+(?:px)?"/i,  '$1 width="100%"')
    .replace(/(<svg\b[^>]*?)\s+height="[\d.]+(?:px)?"/i, '$1')
  return darkifyFills(sized)
}

// ----------------------------------------------------------------
// Shared diagram card shell — used by both error and success states.
// ----------------------------------------------------------------
interface DiagramCardProps {
  code:      string
  isError?:  boolean
  icon?:     React.ReactNode
  label?:    string
  children:  React.ReactNode
}

function DiagramCard({ code, isError = false, icon, label, children }: DiagramCardProps) {
  const border = isError ? 'border-accent-900/30' : 'border-surface-border/60'
  return (
    <div
      className={`group my-4 rounded-xl overflow-hidden border ${border}`}
      style={{ background: '#141414' }}
    >
      <div
        className={`flex items-center justify-between px-4 py-2.5 border-b ${border}`}
        style={{ background: '#111' }}
      >
        <div className="flex items-center gap-2">
          {icon ?? <GitBranch className={`w-3.5 h-3.5 ${isError ? 'text-accent-800' : 'text-content-muted'}`} />}
          <span className={`text-[11px] font-mono font-medium tracking-wide uppercase ${isError ? 'text-accent-800' : 'text-content-tertiary'}`}>
            {isError ? `${label ?? 'Diagram'} (parse error)` : (label ?? 'Diagram')}
          </span>
        </div>
        <CopyButton text={code} />
      </div>
      {children}
    </div>
  )
}

// ----------------------------------------------------------------
// Mermaid diagram block
// ----------------------------------------------------------------

interface MermaidBlockProps {
  code: string
}

function MermaidBlock({ code }: MermaidBlockProps) {
  // Read streaming state from context — no prop drilling, no remounting.
  const isStreaming = useContext(StreamingCtx)

  // Initialise synchronously from cache — renders on mount without any async work.
  const [svg,   setSvg]   = useState<string | null>(() => MERMAID_CACHE.get(code) ?? null)
  const [error, setError] = useState<string | null>(null)

  // Stable per-instance DOM id.
  const id = useRef<string>('')
  if (!id.current) id.current = `mmd-${++_mermaidIdCounter}`

  // Track the last code string we successfully (or unsuccessfully) rendered
  // so we don't re-run mermaid.render() if only isStreaming changed.
  const lastRenderedCode = useRef<string | null>(null)

  useEffect(() => {
    // Cache hit: SVG already populated synchronously on mount — skip all async work.
    if (MERMAID_CACHE.has(code)) return

    // Attempt recovery before giving up on invalid syntax.
    // Most common case: model wrote a mindmap but omitted the 'mindmap' header
    // line, jumping straight to root((Title)). Prepend the missing keyword.
    let codeToRender = code
    if (!isValidMermaidSyntax(code)) {
      const firstLine = code.trim().split('\n')[0].trim().toLowerCase()
      if (firstLine.startsWith('root(')) {
        codeToRender = 'mindmap\n' + code
      } else {
        setError('Unrecognised diagram syntax — showing source')
        return
      }
    }

    // Nothing to do if the code hasn't changed since last render.
    // This fires when isStreaming flips false after a block already rendered.
    if (codeToRender === lastRenderedCode.current) return

    // Debounce strategy:
    //   • isStreaming=true  → wait 600 ms for code to stabilise.
    //     Completed blocks earlier in the response stop changing as soon
    //     as their closing ``` is written, so they render mid-stream.
    //     The last (still-filling) block keeps resetting the timer and
    //     only renders once streaming ends / code stops changing.
    //   • isStreaming=false → render immediately (delay = 0).
    const delay = isStreaming ? 600 : 0
    let cancelled = false

    const timer = setTimeout(async () => {
      try {
        const { svg: out } = await mermaid.render(id.current, codeToRender)
        if (!cancelled) {
          const responsiveSvg = makeResponsiveSvg(out)
          lastRenderedCode.current = codeToRender
          MERMAID_CACHE.set(code, responsiveSvg)
          setSvg(responsiveSvg)
          setError(null)
        }
      } catch (err) {
        console.error('[Mermaid] render failed:', err)
        if (!cancelled) {
          lastRenderedCode.current = codeToRender   // don't retry identical bad code
          setError(err instanceof Error ? err.message : String(err))
          setSvg(null)
        }
      }
    }, delay)

    return () => { cancelled = true; clearTimeout(timer) }
  }, [code, isStreaming])

  // ── Render error: fall back to plain text code block ──
  if (error) {
    return (
      <DiagramCard code={code} isError>
        <div className="overflow-x-auto">
          <pre className="p-4 m-0 text-[13px] leading-relaxed font-mono text-content-secondary whitespace-pre">
            {code}
          </pre>
        </div>
      </DiagramCard>
    )
  }

  // ── Loading (valid syntax, awaiting async render) ──
  // Known code (its SVG evicted) reserves the height it rendered at; otherwise the minimum as before (5.6).
  const knownHeight = MERMAID_HEIGHT.get(code)
  if (!svg && knownHeight !== undefined) {
    return (
      <DiagramCard code={code}>
        <div className="p-4 flex items-center justify-center" style={{ height: knownHeight }}>
          <div className="w-4 h-4 rounded-full border-2 border-surface-border border-t-accent-600 animate-spin" />
        </div>
      </DiagramCard>
    )
  }
  if (!svg) {
    return (
      <div
        className="my-4 rounded-xl border border-surface-border/60 flex items-center justify-center"
        style={{ background: '#141414', minHeight: '280px' }}
      >
        <div className="w-4 h-4 rounded-full border-2 border-surface-border border-t-accent-600 animate-spin" />
      </div>
    )
  }

  // ── Success: render the SVG ──
  return (
    <DiagramCard code={code}>
      {/* Diagram renders at full height — no scroll, no clip.
          The outer ChatArea scroll container handles vertical navigation.
          The system prompt's ≤10 node rule keeps diagrams from being huge. */}
      <div
        className="p-4 diagram-block"
        ref={(el) => { if (el && !MERMAID_HEIGHT.has(code)) MERMAID_HEIGHT.set(code, el.getBoundingClientRect().height) }}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </DiagramCard>
  )
}

// ----------------------------------------------------------------
// ECharts plot block
// ----------------------------------------------------------------

/**
 * Dark-palette base applied to every ECharts option the model generates.
 * The user-supplied option is deep-merged on top, so model values always win.
 * Keeping colour/bg overrides here means the model only needs to specify
 * data (series, axes, title) — not theme boilerplate.
 */
const ECHARTS_DARK_BASE: Record<string, unknown> = {
  backgroundColor: 'transparent',
  textStyle:       { color: '#e5e5e5' },
  // Title: pinned to top with enough room for the legend below it
  title: {
    top: 8,
    left: 'center',
    textStyle:    { color: '#f5f5f5', fontSize: 14 },
    subtextStyle: { color: '#a3a3a3' },
  },
  // Legend: always at the bottom so it never overlaps the title or chart area
  legend: {
    bottom: 4,
    textStyle:     { color: '#a3a3a3' },
    inactiveColor: '#525252',
  },
  tooltip: {
    backgroundColor: '#1a1a1a',
    borderColor:     '#3a3a3a',
    textStyle:       { color: '#f5f5f5' },
  },
  // Grid: generous padding so axis names and tick labels never clip into the plot
  // top accounts for title (≈30px) + any legend that overflows upward
  // left/bottom leave room for y-axis name and x-axis labels
  // right leaves room for the last x-axis label
  grid: {
    top:    55,
    left:   60,
    right:  24,
    bottom: 48,
    containLabel: true,   // auto-expand when tick labels are wider than the margin
  },
  // Accent palette: red / blue / green / orange / purple / cyan / yellow / rose
  color: ['#f87171','#60a5fa','#86efac','#fb923c','#c084fc','#67e8f9','#fcd34d','#f472b6'],
  xAxis: {
    axisLine:      { lineStyle: { color: '#3a3a3a' } },
    axisLabel:     { color: '#a3a3a3' },
    splitLine:     { lineStyle: { color: '#1f1f1f' } },
    nameTextStyle: { color: '#a3a3a3', padding: [8, 0, 0, 0] },
    nameLocation:  'end',
  },
  yAxis: {
    axisLine:      { lineStyle: { color: '#3a3a3a' } },
    axisLabel:     { color: '#a3a3a3' },
    splitLine:     { lineStyle: { color: '#1f1f1f' } },
    nameTextStyle: { color: '#a3a3a3', padding: [0, 0, 8, 0] },
    nameLocation:  'end',
  },
}

/** Recursively merge base into override — override values always win. */
function deepMerge(
  base: Record<string, unknown>,
  override: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(override)) {
    const b = base[k]
    if (
      v !== null && typeof v === 'object' && !Array.isArray(v) &&
      b !== null && typeof b === 'object' && !Array.isArray(b)
    ) {
      result[k] = deepMerge(
        b as Record<string, unknown>,
        v as Record<string, unknown>
      )
    } else {
      result[k] = v
    }
  }
  return result
}

/**
 * scheduleIdle — cross-browser requestIdleCallback wrapper.
 * Returns a cancel function.
 */
/**
 * The ECharts poster: the option rendered by ECharts' own server-side SVG renderer at the live chart's size, without
 * its entry animation, so swapping in the live chart changes nothing on screen. Sanitised like any SVG block (the
 * option came from the model). null when the renderer throws: the caller mounts the live chart instead.
 */
function renderEchartsPoster(option: Record<string, unknown>, width: number): string | null {
  let chart: echarts.ECharts | null = null
  try {
    chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height: 260, locale: 'EN' })
    chart.setOption({ ...option, animation: false })
    return sanitizeSvg(chart.renderToSVGString())
  } catch (err) {
    console.warn('[ECharts] poster render failed:', err)
    return null
  } finally {
    chart?.dispose()
  }
}

function scheduleIdle(cb: () => void): () => void {
  if (typeof requestIdleCallback !== 'undefined') {
    const id = requestIdleCallback(cb, { timeout: 2000 })
    return () => cancelIdleCallback(id)
  }
  const id = setTimeout(cb, 16)
  return () => clearTimeout(id)
}

/**
 * fixSeriesDataFormat
 *
 * Defensive repair for the most common LLM data format mistake:
 *   xAxis.type: "value"  +  series[i].data: [y0, y1, …]   ← flat, no x coords
 *
 * ECharts silently produces an empty chart in this case because "value" axes
 * expect [[x, y], …] pairs, not flat y-arrays.
 *
 * When all of the following are true the function synthesises x-coords:
 *  • option.xAxis is a single object (not an array) with type === "value"
 *  • option.xAxis has min / max defined (so we can derive the x range)
 *  • a series element has data that is a flat array of numbers (not [[x,y]…])
 *
 * Any series already in [[x,y]…] format is left unchanged.
 */
function fixSeriesDataFormat(opt: Record<string, unknown>): Record<string, unknown> {
  const xAxis = opt.xAxis
  if (!xAxis || Array.isArray(xAxis) || typeof xAxis !== 'object') return opt
  const xa = xAxis as Record<string, unknown>
  if (xa['type'] !== 'value') return opt

  const xMin  = typeof xa['min']  === 'number' ? xa['min']  : null
  const xMax  = typeof xa['max']  === 'number' ? xa['max']  : null
  const xData = Array.isArray(xa['data']) ? xa['data'] as unknown[] : null

  const rawSeries = opt.series
  if (!Array.isArray(rawSeries)) return opt

  const fixedSeries = rawSeries.map((s) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return s
    const series = s as Record<string, unknown>
    const data   = series['data']
    if (!Array.isArray(data) || data.length === 0) return series

    // Already [[x,y],…] — leave as-is
    if (Array.isArray(data[0])) return series

    // Flat number array — synthesise x coordinates
    const n = data.length
    let xs: number[]

    if (xData && xData.length === n) {
      xs = xData.map(Number)
    } else if (xMin !== null && xMax !== null) {
      xs = Array.from({ length: n }, (_, i) => xMin + (i / (n - 1)) * (xMax - xMin))
    } else {
      return series  // can't fix — no x reference
    }

    return { ...series, data: data.map((y, i) => [xs[i], Number(y)]) }
  })

  return { ...opt, series: fixedSeries }
}

// ----------------------------------------------------------------
// sanitizeFormatters
//
// Strips formatter strings that ECharts cannot safely evaluate:
//  - JS function strings ("function(...)" or arrow "=>")
//  - Partial-substitution hybrids: "{value} units", "150×{value}"
//
// A formatter is KEPT when it consists entirely of:
//  - ECharts template tokens: {a}, {b}, {c}, {d}, {e}, {value} (+ optional %)
//  - Safe separators: whitespace, \n, colon, comma, slash, pipe, <br/>
//
// Examples kept:  "{value}"  "{c}"  "{b}"  "{d}%"  "{c}\n{b}"  "{b}: {c}"
// Examples dropped: "{value} AD"  "function(v){...}"  "Year {c}"
// ----------------------------------------------------------------
function isSafeFormatter(v: string): boolean {
  if (v.includes('function') || v.includes('=>')) return false
  // Strip all valid ECharts tokens (single letter or "value", optional %)
  const stripped = v
    .replace(/\{(?:[a-eA-E]|value)\}%?/g, '')
    .replace(/<br\s*\/?>/gi, '')
  // Remaining chars must only be safe separator characters
  return /^[\s\n:,/|]*$/.test(stripped)
}

function sanitizeFormatters(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(sanitizeFormatters)
  if (obj !== null && typeof obj === 'object') {
    const result: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (k === 'formatter' && typeof v === 'string' && !isSafeFormatter(v)) {
        // Drop unsafe formatter — ECharts default is always readable
        continue
      }
      result[k] = sanitizeFormatters(v)
    }
    return result
  }
  return obj
}

// ----------------------------------------------------------------
// fixYearAxes
//
// ECharts type:"value" axes auto-format numbers with locale commas:
// 1260 → "1,260". For year-range axes (min ≥ 1000, max ≤ 2200) this
// looks wrong. Setting formatter:"{value}" bypasses locale formatting
// and shows the raw integer — "1260", "1271", etc.
//
// Only patches axes that are type:"value" with min/max in the year
// range AND have no explicit formatter already set.
// ----------------------------------------------------------------
function isYearRange(axis: Record<string, unknown>): boolean {
  if (axis['type'] !== 'value') return false
  const min = typeof axis['min'] === 'number' ? axis['min'] : null
  const max = typeof axis['max'] === 'number' ? axis['max'] : null
  // If explicit min/max in year range, or if series data implies years
  if (min !== null && max !== null) {
    return min >= 800 && max <= 2200 && (max - min) < 1000
  }
  return false
}

function fixYearAxes(opt: Record<string, unknown>): Record<string, unknown> {
  const patchAxis = (axis: unknown): unknown => {
    if (!axis || typeof axis !== 'object' || Array.isArray(axis)) return axis
    const a = axis as Record<string, unknown>
    if (!isYearRange(a)) return axis
    // Only add formatter if not already set
    if (a['axisLabel'] && typeof a['axisLabel'] === 'object') {
      const al = a['axisLabel'] as Record<string, unknown>
      if (al['formatter']) return axis  // already has one, leave alone
      return { ...a, axisLabel: { ...al, formatter: '{value}' } }
    }
    return { ...a, axisLabel: { ...(a['axisLabel'] as object ?? {}), formatter: '{value}' } }
  }

  const result = { ...opt }
  if (result['xAxis']) result['xAxis'] = Array.isArray(result['xAxis'])
    ? (result['xAxis'] as unknown[]).map(patchAxis)
    : patchAxis(result['xAxis'])
  if (result['yAxis']) result['yAxis'] = Array.isArray(result['yAxis'])
    ? (result['yAxis'] as unknown[]).map(patchAxis)
    : patchAxis(result['yAxis'])
  return result
}

// ----------------------------------------------------------------
// looksLikeEChartsOption
//
// Returns true when a parsed JSON object looks like an ECharts option
// (has a series array). Used to route ```json blocks that the model
// accidentally tagged as json instead of echarts.
// ----------------------------------------------------------------
function looksLikeEChartsOption(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
  const obj = parsed as Record<string, unknown>
  return Array.isArray(obj['series']) && obj['series'].length > 0
}

interface EchartsBlockProps {
  code: string
}

function EchartsBlock({ code }: EchartsBlockProps) {
  const isStreaming = useContext(StreamingCtx)

  // `option` = parsed + dark-themed + format-fixed option object.
  // `renderOption` = what ReactECharts actually receives, deferred to idle time
  // so that echarts.init() never blocks a streaming token render.
  // Both initialise synchronously from cache on remount — no spinner, no idle delay.
  const _ecCached = ECHARTS_CACHE.get(code) ?? null
  const [option,       setOption]       = useState<Record<string, unknown> | null>(_ecCached)
  const [error,        setError]        = useState<string | null>(null)
  // The poster: the same option rendered to an SVG string (no live instance); live: the interactive chart.
  const [poster,       setPoster]       = useState<string | null>(null)
  const [live,         setLive]         = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  const lastParsedCode = useRef<string | null>(_ecCached ? code : null)

  // ── Parse JSON when code changes (debounced while streaming) ──
  useEffect(() => {
    // Cache hit: option + renderOption already populated synchronously on mount.
    if (ECHARTS_CACHE.has(code)) return
    if (code === lastParsedCode.current) return
    const delay = isStreaming ? 600 : 0
    let cancelled = false

    const timer = setTimeout(() => {
      if (cancelled) return

      // ── JSON repair: fix the most common model output mistakes ───
      // Models occasionally produce slightly malformed JSON:
      //   1. Trailing commas before } or ]
      //   2. A stray { before a "key": pair inside an object
      // We try the raw code first, then the repaired version.
      function repairEChartsJson(raw: string): string {
        let s = raw.trim()
        s = s.replace(/,(\s*[}\]])/g, '$1')                        // trailing commas
        s = s.replace(/([,{\[]\s*)\{(\s*"[^"]+"\s*:)/g, '$1$2')   // stray { before key
        return s
      }

      function tryParse(src: string): Record<string, unknown> {
        const p = JSON.parse(src)
        if (typeof p !== 'object' || Array.isArray(p) || p === null)
          throw new Error('ECharts option must be a JSON object')
        return p as Record<string, unknown>
      }

      try {
        let parsed: Record<string, unknown>
        try {
          parsed = tryParse(code)
        } catch {
          // First parse failed — attempt light repair
          parsed = tryParse(repairEChartsJson(code))
        }
        lastParsedCode.current = code
        const merged    = deepMerge(ECHARTS_DARK_BASE, parsed)
        // Order matters: sanitize model formatters FIRST, then fixYearAxes adds correct ones.
        // If reversed, fixYearAxes skips axes that already have a (bad) model formatter,
        // then sanitizeFormatters removes it — leaving year axes with no formatter at all.
        const sanitized = sanitizeFormatters(fixSeriesDataFormat(merged)) as Record<string, unknown>
        const fixed     = fixYearAxes(sanitized)
        ECHARTS_CACHE.set(code, fixed)
        setOption(fixed)
        setError(null)
      } catch (err) {
        lastParsedCode.current = code
        setError(err instanceof Error ? err.message : String(err))
        setOption(null)
      }
    }, delay)

    return () => { cancelled = true; clearTimeout(timer) }
  }, [code, isStreaming])

  // ── Poster: rendered at idle time (or from the cache at once), at the box's width ──
  // echarts.init + setOption is synchronous CPU work; the SVG string is cached, so a remount shows it immediately.
  useLayoutEffect(() => {
    if (!option || live) return
    const width = Math.round(boxRef.current?.clientWidth || 600)
    const key = `${code}@${width}`
    const hit = ECHARTS_POSTER.get(key)
    if (hit) { setPoster(hit); return }
    return scheduleIdle(() => {
      const svg = renderEchartsPoster(option, width)
      if (svg === null) { setLive(true); return }
      ECHARTS_POSTER.set(key, svg)
      setPoster(svg)
    })
  }, [option, code, live])

  // ── Live: on the first pointer interaction, or after one second in view ──
  useEffect(() => {
    const el = boxRef.current
    if (!el || live || !option || typeof IntersectionObserver === 'undefined') return
    let timer: ReturnType<typeof setTimeout> | undefined
    const io = new IntersectionObserver((entries) => {
      const on = entries.some((x) => x.isIntersecting)
      if (on && timer === undefined) timer = setTimeout(() => setLive(true), 1000)
      if (!on && timer !== undefined) { clearTimeout(timer); timer = undefined }
    })
    io.observe(el)
    return () => { io.disconnect(); if (timer !== undefined) clearTimeout(timer) }
  }, [live, option])
  const goLive = () => { if (option && !live) setLive(true) }

  const border = error ? 'border-accent-900/30' : 'border-surface-border/60'

  return (
    <div
      className={`group my-4 rounded-xl overflow-hidden border ${border}`}
      style={{ background: '#141414' }}
    >
      {/* Header bar */}
      <div
        className={`flex items-center justify-between px-4 py-2.5 border-b ${border}`}
        style={{ background: '#111' }}
      >
        <div className="flex items-center gap-2">
          <BarChart2 className={`w-3.5 h-3.5 ${error ? 'text-accent-800' : 'text-content-muted'}`} />
          <span className={`text-[11px] font-mono font-medium tracking-wide uppercase ${error ? 'text-accent-800' : 'text-content-tertiary'}`}>
            {error ? 'Plot (parse error)' : 'Plot'}
          </span>
        </div>
        <CopyButton text={code} />
      </div>

      {/* Body */}
      {error ? (
        <div className="overflow-x-auto">
          <pre className="p-4 m-0 text-[13px] leading-relaxed font-mono text-content-secondary whitespace-pre">
            {code}
          </pre>
        </div>
      ) : (
        // One 260 px box for loading, poster and live chart (5.6).
        <div className="p-2">
          <div ref={boxRef} data-chart-box style={{ height: 260, width: '100%' }} onPointerEnter={goLive} onPointerDown={goLive}>
            {live && option ? (
              <ReactECharts
                option={{ ...option, animation: false }}
                style={{ height: '260px', width: '100%' }}
                opts={{ renderer: 'svg', locale: 'EN' }}
                notMerge
              />
            ) : poster ? (
              <div data-testid="echarts-poster" style={{ height: 260, width: '100%' }} dangerouslySetInnerHTML={{ __html: poster }} />
            ) : (
              <div className="flex items-center justify-center" style={{ height: '100%' }}>
                <div className="w-4 h-4 rounded-full border-2 border-surface-border border-t-accent-600 animate-spin" />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// ----------------------------------------------------------------
// SVG render block
//
// Renders raw SVG markup from ```svg fenced code blocks directly into
// the chat. Uses dangerouslySetInnerHTML on the output of sanitizeSvg: skills
// and fetched pages can steer the model, so the markup is not trusted (the
// CSP blocks inline handlers and remote loads as a second layer).
//
// Streaming behaviour: same debounce pattern as MermaidBlock.
//   isStreaming=true  → 600ms debounce (waits for ``` close)
//   isStreaming=false → renders immediately
// The rendered SVG is stored in state so partial SVG mid-stream never
// flashes corrupted markup — we only commit once the code stabilises.
//
// Layout: reuses DiagramCard shell (header bar + copy button) with a
// dedicated "SVG" label and the Shapes icon from lucide-react.
// ----------------------------------------------------------------

interface SvgBlockProps {
  code: string
}

function SvgBlock({ code }: SvgBlockProps) {
  const isStreaming = useContext(StreamingCtx)
  // Initialise synchronously from cache — avoids re-validation on scroll remount.
  const [renderedSvg, setRenderedSvg] = useState<string | null>(() => SVG_CACHE.get(code) ?? null)
  const lastRenderedCode = useRef<string | null>(null)

  useEffect(() => {
    // Cache hit: SVG already populated synchronously on mount — skip re-validation.
    if (SVG_CACHE.has(code)) return

    if (code === lastRenderedCode.current) return

    const delay = isStreaming ? 600 : 0
    let cancelled = false

    const timer = setTimeout(() => {
      if (cancelled) return
      // Basic structural validation — must contain an opening <svg tag
      if (!code.trim().toLowerCase().includes('<svg')) {
        setRenderedSvg(null)
        return
      }
      lastRenderedCode.current = code
      const clean = sanitizeSvg(code) // scripts, handlers, embeds and external refs removed (SKILLS §10)
      SVG_CACHE.set(code, clean)
      setRenderedSvg(clean || null)
    }, delay)

    return () => { cancelled = true; clearTimeout(timer) }
  }, [code, isStreaming])

  if (!renderedSvg) {
    return (
      <div
        className="my-4 rounded-xl border border-surface-border/60 px-4 py-6 flex justify-center"
        style={{ background: '#141414' }}
      >
        <div className="w-4 h-4 rounded-full border-2 border-surface-border border-t-accent-600 animate-spin" />
      </div>
    )
  }

  return (
    <DiagramCard
      code={code}
      icon={<Shapes className="w-3.5 h-3.5 text-content-muted" />}
      label="SVG"
    >
      <div
        className="p-4 diagram-block"
        dangerouslySetInnerHTML={{ __html: renderedSvg }}
      />
    </DiagramCard>
  )
}

// ----------------------------------------------------------------
// Copy button
// ----------------------------------------------------------------
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = useCallback(async () => {
    const markCopied = () => { setCopied(true); setTimeout(() => setCopied(false), 2000) }
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // Fallback for environments without clipboard API
      const el = document.createElement('textarea')
      el.value = text
      document.body.appendChild(el)
      el.select()
      document.execCommand('copy')
      document.body.removeChild(el)
    }
    markCopied()
  }, [text])

  return (
    <button
      onClick={handleCopy}
      className={cn(
        'flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium',
        'transition-all duration-150',
        'border',
        copied
          ? 'bg-emerald-950/50 border-emerald-800/40 text-emerald-400'
          : 'bg-surface-DEFAULT border-surface-border text-content-tertiary hover:text-content-secondary hover:border-surface-hover'
      )}
    >
      {copied
        ? <><Check className="w-3 h-3" />Copied</>
        : <><Copy className="w-3 h-3" />Copy</>
      }
    </button>
  )
}

// ----------------------------------------------------------------
// Code block component
// ----------------------------------------------------------------
// Matplotlib block
//
// Sends the Python script to the main process via window.api.renderMatplotlib,
// which wraps it with: dark-theme rcParams, pre-imported plt/np, and the
// savefig → base64 epilogue.  The result is displayed as a PNG image.
//
// While streaming, rendering is deferred (same 600ms debounce as ECharts/Mermaid).
// If python3 is missing or matplotlib is not installed, the error is shown
// and the raw code is displayed as a fallback.
// ----------------------------------------------------------------
interface MatplotlibBlockProps {
  code: string
}

function MatplotlibBlock({ code }: MatplotlibBlockProps) {
  const isStreaming = useContext(StreamingCtx)
  const chatId      = useContext(ChatIdCtx)
  // Initialise synchronously from cache — avoids the IPC round-trip on scroll remount.
  const [imageUrl,    setImageUrl]    = useState<string | null>(() => MATPLOTLIB_CACHE.get(code) ?? null)
  const [error,       setError]       = useState<string | null>(null)
  const [running,     setRunning]     = useState(false)
  const lastRenderedCode = useRef<string | null>(null)
  // Always holds the latest code value so timeout callbacks can detect staleness.
  const lastCodeRef = useRef<string>(code)

  useEffect(() => {
    lastCodeRef.current = code

    // Cache hit: image already populated synchronously on mount — skip IPC call.
    if (MATPLOTLIB_CACHE.has(code)) return

    // Skip if we already rendered this exact code.
    if (code === lastRenderedCode.current) return

    let cancelled = false

    // While streaming: wait 800ms of code stability before executing.
    // At ~71 tok/s, 800ms ≈ 57 tokens of silence — reliable indicator that
    // the closing ``` has been received and the model has moved on.
    // After streaming ends: 200ms settle delay is sufficient.
    const delay = isStreaming ? 800 : 200

    const timer = setTimeout(async () => {
      if (cancelled) return
      // If code changed during our wait (another effect ran), abort — the
      // newer invocation will handle the updated code.
      if (lastCodeRef.current !== code) return

      setRunning(true)
      lastRenderedCode.current = code
      try {
        const result = await window.api.renderMatplotlib(code)
        if (cancelled) return
        if (result.success && result.imageBase64) {
          setImageUrl(MATPLOTLIB_CACHE.put(code, result.imageBase64) ?? `data:image/png;base64,${result.imageBase64}`)
          setError(null)

          // Image RAG: Fire and forget storage. Extract caption directly from code.
          if (chatId) {
            const titleMatch  = code.match(/plt\.(?:title|suptitle)\(\s*['"]([^'"]+)['"]/)
            const xlabelMatch = code.match(/plt\.xlabel\(\s*['"]([^'"]+)['"]/)
            const varMatch    = code.match(/^(\w+)\s*=/m)
            const extractedCaption = titleMatch?.[1] ?? xlabelMatch?.[1] ?? (varMatch ? `chart of ${varMatch[1]}` : 'chart')
            window.api.storePlot({ chatId, code, imageBase64: result.imageBase64, caption: String(extractedCaption) })
              .catch(err => console.warn('[MatplotlibBlock] Could not store plot:', err))
          }

          // Observability artifact capture — fire-and-forget, never blocks render path
          window.api.obsGetPrefs()
            .then((prefs) => {
              if (prefs.observabilityEnabled && prefs.includeImages && result.imageBase64) {
                void window.api.obsCaptureArtifact({
                  type: 'chart_image',
                  payload: {
                    label:    'matplotlib_chart',
                    base64:   result.imageBase64,
                    pySource: code,
                  },
                  ts: Date.now(),
                })
              }
            })
            .catch(() => { /* non-fatal */ })
        } else {
          setError(result.error ?? 'matplotlib render failed')
          setImageUrl(null)
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (!cancelled) setRunning(false)
      }
    }, delay)

    return () => { cancelled = true; clearTimeout(timer) }
  }, [code, isStreaming, chatId])

  const border = error ? 'border-accent-900/30' : 'border-surface-border/60'

  return (
    <div
      className={`group my-4 rounded-xl overflow-hidden border ${border}`}
      style={{ background: '#141414' }}
    >
      {/* Header */}
      <div
        className={`flex items-center justify-between px-4 py-2.5 border-b ${border}`}
        style={{ background: '#111' }}
      >
        <div className="flex items-center gap-2">
          <LineChart className={`w-3.5 h-3.5 ${error ? 'text-accent-800' : 'text-content-muted'}`} />
          <span className={`text-[11px] font-mono font-medium tracking-wide uppercase ${error ? 'text-accent-800' : 'text-content-tertiary'}`}>
            {error ? 'Plot (error)' : 'Plot'}
          </span>
        </div>
        <CopyButton text={code} />
      </div>

      {/* Body: one 16:9 box for loading and the image (5.6) */}
      {error ? (
        <div className="p-4 space-y-2">
          <p className="text-xs text-accent-500 font-mono whitespace-pre-wrap">
            {error.split('\n').slice(0, 3).join('\n')}
          </p>
          <details className="group">
            <summary className="text-xs text-content-tertiary cursor-pointer select-none hover:text-content-secondary">
              Show code
            </summary>
            <pre className="mt-2 text-[12px] leading-relaxed font-mono text-content-secondary whitespace-pre overflow-x-auto">
              {code}
            </pre>
          </details>
        </div>
      ) : (
        <div className="p-2">
          <div data-chart-box className="w-full rounded-lg overflow-hidden flex items-center justify-center gap-3" style={{ aspectRatio: '16/9', background: imageUrl ? '#0f0f0f' : undefined }}>
            {imageUrl && !running ? (
              <img src={imageUrl} alt="matplotlib chart" decoding="async" className="w-full h-full rounded-lg" style={{ display: 'block' }} />
            ) : (
              <>
                <div className="w-4 h-4 rounded-full border-2 border-surface-border border-t-accent-600 animate-spin" />
                <span className="text-xs text-content-muted">{running ? 'Running Python…' : 'Rendering…'}</span>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// ----------------------------------------------------------------
interface CodeProps extends ComponentPropsWithoutRef<'code'> {
  inline?:    boolean
  className?: string
  children?:  React.ReactNode
}

function CodeBlock({ className, children }: CodeProps) {
  // react-markdown's markdown parser always appends a trailing '\n' to the
  // content of fenced code blocks (even single-line ones) but never to
  // inline backtick spans. This is the most reliable way to distinguish
  // the two — more reliable than the `inline` prop which is not consistently
  // passed across react-markdown versions.
  const raw     = String(children ?? '')
  const isBlock = raw.endsWith('\n') || /language-\w+/.test(className ?? '')
  const rawCode = raw.replace(/\n$/, '')
  const match   = /language-(\w+)/.exec(className ?? '')
  const lang    = match?.[1]
  const kind    = classifyCodeBlock(lang)

  const cacheKey = `${lang ?? 'auto'}::${rawCode}`
  const cachedHtml = HIGHLIGHT_CACHE.get(cacheKey)

  // Async syntax highlighting — initialized to cached value if available,
  // avoiding any delay or re-render upon remounting during scroll.
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(cachedHtml ?? null)

  useEffect(() => {
    // Only run for blocks that reach the hljs render path — skip special kinds
    // that return their own component (Mermaid, Matplotlib, ECharts, SVG).
    if (
      !isBlock ||
      !lang || !hljs.getLanguage(lang) ||
      kind === 'mermaid' ||
      kind === 'matplotlib' ||
      kind === 'svg' ||
      kind === 'echarts' ||
      (lang === 'python' && isPlottingPython(rawCode))
    ) return

    // If already cached and state matches, skip running highlight.js
    if (cachedHtml && highlightedHtml === cachedHtml) return

    // If cached but state doesn't match, update immediately
    if (cachedHtml) {
      setHighlightedHtml(cachedHtml)
      return
    }

    // Reset to plain text immediately so the old highlighted content is never
    // shown for a different code string while the new idle task is pending.
    setHighlightedHtml(null)
    const cancel = scheduleIdle(() => {
      let result: string
      try {
        result = hljs.highlight(rawCode, { language: lang, ignoreIllegals: true }).value
      } catch {
        return // stays plain text — rawCode must never go through innerHTML
      }
      HIGHLIGHT_CACHE.set(cacheKey, result)
      setHighlightedHtml(result)
    })
    return cancel
  }, [rawCode, lang, isBlock, kind, cachedHtml, highlightedHtml, cacheKey])

  // ── Inline code ──
  if (!isBlock) {
    return <code className={className}>{children}</code>
  }

  // ── Mermaid diagram ──
  if (kind === 'mermaid') {
    return <MermaidBlock code={rawCode} />
  }

  // ── Matplotlib chart ──
  if (kind === 'matplotlib') {
    return <MatplotlibBlock code={rawCode} />
  }

  // ── Python plotting auto-detect (Gemma 4 fallback) ──
  // Gemma 4 sometimes emits ```python instead of ```matplotlib.
  // If the code imports matplotlib and contains a draw call, route it
  // to MatplotlibBlock transparently — existing ```matplotlib blocks
  // are already handled above and are unaffected by this branch.
  if (lang === 'python' && isPlottingPython(rawCode)) {
    return <MatplotlibBlock code={rawCode} />
  }

  // ── SVG diagram ──
  if (kind === 'svg') {
    return <SvgBlock code={rawCode} />
  }

  // ── ECharts interactive plot ──
  // Also catches ```json blocks that the model tagged incorrectly — if the
  // parsed object looks like an ECharts option (has a series array) we render
  // it as a chart instead of a syntax-highlighted code block.
  if (kind === 'echarts') {
    return <EchartsBlock code={rawCode} />
  }
  if (lang === 'json') {
    try {
      const parsed = JSON.parse(rawCode)
      if (looksLikeEChartsOption(parsed)) {
        return <EchartsBlock code={rawCode} />
      }
    } catch { /* not valid JSON — fall through to code block */ }
  }

  // ── Syntax-highlighted code block (highlight.js) ──
  // Highlighting is deferred to an idle callback (see useEffect above).
  // Plain text is shown immediately on mount so layout/paint is never blocked.

  return (
    <div
      className="group my-4 rounded-xl overflow-hidden border border-surface-border/60"
      style={{ background: '#141414' }}
    >
      {/* Header bar */}
      <div
        className="flex items-center justify-between px-4 py-2.5 border-b border-surface-border/60"
        style={{ background: '#111' }}
      >
        <div className="flex items-center gap-2">
          <Terminal className="w-3.5 h-3.5 text-content-muted" />
          <span className="text-[11px] font-mono font-medium text-content-tertiary tracking-wide uppercase">
            {lang ?? 'code'}
          </span>
        </div>
        <CopyButton text={rawCode} />
      </div>

      {/* Code body — switches from plain text to highlighted HTML once idle cb fires */}
      <div className="overflow-x-auto">
        <pre className="p-4 m-0 text-[13px] leading-relaxed font-mono">
          {highlightedHtml !== null ? (
            <code
              className={lang ? `hljs language-${lang}` : 'hljs'}
              dangerouslySetInnerHTML={{ __html: highlightedHtml }}
            />
          ) : (
            <code className={lang ? `hljs language-${lang}` : 'hljs'}>
              {rawCode}
            </code>
          )}
        </pre>
      </div>
    </div>
  )
}

interface MarkdownBlockProps {
  content: string
  isLast: boolean
  isStreaming: boolean
  components: Components
}

const MarkdownBlock = memo(
  function MarkdownBlock({ content, isLast, isStreaming, components }: MarkdownBlockProps) {
    return (
      <StreamingCtx.Provider value={isStreaming}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkMath]}
          rehypePlugins={[rehypeKatex]}
          components={components}
        >
          {content}
        </ReactMarkdown>
      </StreamingCtx.Provider>
    )
  },
  (prev, next) => {
    return (
      prev.content === next.content &&
      prev.isLast === next.isLast &&
      prev.isStreaming === next.isStreaming
    )
  }
)

// ----------------------------------------------------------------
// Component map — created ONCE per MarkdownRenderer instance.
//
// isStreaming is NOT threaded through here any more.  MermaidBlock
// reads it from StreamingCtx so this object never needs to be
// recreated, which means no MermaidBlock ever remounts mid-stream
// and loses its already-rendered SVG.
// ----------------------------------------------------------------

function buildComponents(): Components {
  return {
    code: (props) => <CodeBlock {...props} />,

    // Suppress the default <pre> wrapper — CodeBlock renders its own
    pre: ({ children }) => <>{children}</>,

    // Remote images never auto-load (SKILLS §10: an image URL can carry chat data out). The CSP already blocks them;
    // this shows the host instead of a broken image. data:/blob: images render as before.
    img: ({ src, alt }) => {
      const url = typeof src === 'string' ? src : ''
      if (!/^(https?:)?\/\//i.test(url)) return <img src={url} alt={alt ?? ''} className="max-w-full rounded-lg" />
      let host = url
      try { host = new URL(url, 'https://x').host } catch { /* keep the raw text */ }
      return (
        <span data-remote-image="" title={url} className="inline-flex items-center gap-1.5 text-[12px] text-content-tertiary border border-surface-border rounded-md px-2 py-0.5 align-middle">
          Remote image not loaded · {host}{alt ? ` · ${alt}` : ''}
        </span>
      )
    },

    // Open links in default OS browser via Electron shell.openExternal
    a: ({ href, children }) => (
      <a
        href={href}
        className="text-accent-400 underline underline-offset-2 hover:text-accent-300 cursor-pointer transition-colors"
        onClick={(e) => {
          e.preventDefault()
          if (href) window.api.openExternal(href).catch(console.error)
        }}
      >
        {children}
      </a>
    ),

    // ── GFM table components ─────────────────────────────────────
    table: ({ children }) => (
      <div
        className="my-4 w-full overflow-x-auto rounded-xl border border-surface-border/60"
        style={{ background: '#141414' }}
      >
        <table className="w-full border-collapse text-[13px]">
          {children}
        </table>
      </div>
    ),
    thead: ({ children }) => (
      <thead style={{ background: '#111' }}>{children}</thead>
    ),
    tbody: ({ children }) => (
      <tbody>{children}</tbody>
    ),
    tr: ({ children }) => (
      <tr className="border-b border-surface-border/50 last:border-0">{children}</tr>
    ),
    th: ({ children }) => (
      <th className="px-4 py-2.5 text-left text-[11px] font-semibold tracking-wide uppercase
                     text-content-tertiary border-r border-surface-border/40 last:border-0">
        {children}
      </th>
    ),
    td: ({ children }) => (
      <td className="px-4 py-2.5 text-content-secondary leading-relaxed
                     border-r border-surface-border/30 last:border-0">
        {children}
      </td>
    ),

    // ── GFM task-list checkbox ────────────────────────────────────
    input: ({ type, checked }) =>
      type === 'checkbox' ? (
        <input
          type="checkbox"
          checked={checked}
          readOnly
          className="mr-2 accent-accent-600 cursor-default"
        />
      ) : null,
  }
}


/** The "Thought Process" accordion for <think> text inside an answer. */
function ThoughtDetails({ thought, isThinking }: { thought: string; isThinking: boolean }) {
  return (
        <details
          className="group/think mb-3 rounded-lg overflow-hidden
                     border border-accent-900/30
                     bg-[rgba(127,29,29,0.04)]"
        >
          <summary
            className="flex items-center gap-2 px-3 py-2
                       text-[11px] font-medium text-content-muted
                       cursor-pointer select-none list-none
                       [&::-webkit-details-marker]:hidden
                       hover:text-content-secondary transition-colors duration-100"
          >
            <ChevronRight
              className="w-3 h-3 flex-shrink-0 transition-transform duration-150
                         group-open/think:rotate-90"
            />
            {isThinking ? 'Thinking…' : 'Thought Process'}
            {isThinking && (
              <span
                className="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-accent-600 animate-pulse"
              />
            )}
          </summary>

          {/* Thought body */}
          <div
            className="px-3 pb-3 pt-2 border-t border-accent-900/20
                       max-h-52 overflow-y-auto
                       text-[11px] text-content-muted/70 font-mono
                       leading-relaxed whitespace-pre-wrap"
          >
            {thought || '…'}
          </div>
        </details>
  )
}

// ----------------------------------------------------------------
// MarkdownRenderer — public API
// ----------------------------------------------------------------

interface MarkdownRendererProps {
  content:     string
  isStreaming?: boolean
  variant?:    'assistant' | 'user'   // default: 'assistant'
}

export const MarkdownRenderer = memo(function MarkdownRenderer({ content, isStreaming = false, variant = 'assistant' }: MarkdownRendererProps) {
  // ── Hooks that must run unconditionally (before any early return) ─────────
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const userComponents = useMemo(() => buildComponents(), [])
  // Prepend hard line breaks to non-fence lines so Shift+Enter newlines render
  // as <br> in the user bubble. Currency dollars are escaped like the
  // assistant path, or pasted "$15B … $1.35B" pairs into one KaTeX span that
  // can't wrap and overflows the chat. Must be computed unconditionally.
  const prepared = useMemo(() => escapeCurrencyDollars(prepareUserContent(content)), [content])

  // ── User variant — no think parsing, no cursor ───────────────────────────
  // Known /skill commands are tinted (the text is unchanged).
  if (variant === 'user') {
    return (
      <StreamingCtx.Provider value={false}>
        <div className="prose-chat prose-user selectable">
          <ReactMarkdown
            remarkPlugins={[remarkGfm, remarkMath]}
            rehypePlugins={[rehypeKatex, [rehypeSkillCommands, { slugs: knownSkillSlugs() }]]}
            components={userComponents}
          >
            {prepared}
          </ReactMarkdown>
        </div>
      </StreamingCtx.Provider>
    )
  }

  // ── Assistant variant — existing logic unchanged ──────────────────────────
  // Memoised so the O(n) string scans only run when content actually changes,
  // not on every re-render during streaming (which can fire 10–50× per second).
  const { thought, answer: rawAnswer, isThinking } = useMemo(
    () => parseThinkBlocks(content, !isStreaming),
    [content, isStreaming]
  )
  // Escape currency dollar signs ($164.65 → \$164.65) before remarkMath sees
  // the content, so price strings are never fed to KaTeX as inline math.
  const answer = useMemo(() => escapeCurrencyDollars(rawAnswer), [rawAnswer])
  const answerBlocks = useMemo(() => splitMarkdownIntoBlocks(answer), [answer])
  const hasThought = thought.length > 0

  // buildComponents() has no deps — created once, never recreated.
  // isStreaming is propagated to MermaidBlock via StreamingCtx instead.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const components = useMemo(() => buildComponents(), [])

  return (
    <StreamingCtx.Provider value={isStreaming}>
    <div className="prose-chat selectable">

      {/* ── Thought Process accordion ─────────────────────────── */}
      {hasThought && <ThoughtDetails thought={thought} isThinking={isThinking} />}

      {/* ── Main answer ───────────────────────────────────────── */}
      {answerBlocks.length > 0 && (
        <div className="space-y-4">
          {answerBlocks.map((block, index) => {
            const isLastBlock = index === answerBlocks.length - 1
            return (
              <MarkdownBlock
                key={index}
                content={block}
                isLast={isLastBlock}
                isStreaming={isStreaming && isLastBlock}
                components={components}
              />
            )
          })}
        </div>
      )}

      {/* Blinking cursor while streaming (shown during thinking OR answer) */}
      {isStreaming && (isThinking || answer) && (
        <span className="cursor-blink" aria-hidden />
      )}
    </div>
    </StreamingCtx.Provider>
  )
})

// ----------------------------------------------------------------
// MarkdownRow — one markdown block of an answer, as a chat row (ChatRows.tsx; specs/chat-renderer-rebuild.md 5.1).
//
// The same DOM as one block inside MarkdownRenderer: the answer's top margin on its first block, the think accordion
// (if any) before it, the cursor after the streaming block. md-cont gives a later block the margins it had as a
// space-y-4 sibling; md-trim drops the trailing margins that used to collapse into the next sibling (the next row
// carries them, lib/chatRows.ts). Not trimmed while the cursor follows (the cursor's line kept them inside).
// ----------------------------------------------------------------
interface MarkdownRowProps {
  content:   string
  first:     boolean
  streaming: boolean
  cursor:    boolean
  thought:   { text: string; isThinking: boolean } | null
}

let ROW_COMPONENTS: Components | null = null
/** A closed block's element tree, parsed once per content (the components hold no per-instance state). */
function parsedBlock(content: string): React.ReactElement {
  const hit = PARSED_CACHE.get(content)
  if (hit) return hit.tree
  ROW_COMPONENTS ??= buildComponents()
  const tree = ReactMarkdown({ remarkPlugins: [remarkGfm, remarkMath], rehypePlugins: [rehypeKatex], components: ROW_COMPONENTS, children: content })
  // Estimated: the element tree costs a few times its source text.
  PARSED_CACHE.set(content, { tree, bytes: stringBytes(content) * 4 })
  return tree
}

export const MarkdownRow = memo(function MarkdownRow({ content, first, streaming, cursor, thought }: MarkdownRowProps) {
  ROW_COMPONENTS ??= buildComponents()
  const components = ROW_COMPONENTS
  return (
    <div style={first ? { marginTop: '0.6rem' } : undefined}>
      <StreamingCtx.Provider value={streaming}>
        <div className="prose-chat selectable">
          {thought && <ThoughtDetails thought={thought.text} isThinking={thought.isThinking} />}
          {content && (
            <div className={cn('space-y-4', !first && 'md-cont', !cursor && 'md-trim')}>
              {streaming
                ? <MarkdownBlock content={content} isLast isStreaming components={components} />
                : <StreamingCtx.Provider value={false}>{parsedBlock(content)}</StreamingCtx.Provider>}
            </div>
          )}
          {cursor && <span className="cursor-blink" aria-hidden />}
        </div>
      </StreamingCtx.Provider>
    </div>
  )
})
