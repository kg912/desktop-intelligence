// SKILLS_SPEC_V2 §10 evaluation: replays Appendix A against one model and arm and writes a results table to
// specs/research/. Arm A = the monolith (BASE_SYSTEM_PROMPT; only skill-builder indexed, as under DI_SKILLS_MONOLITH=1),
// Arm B = CORE + the SKILLS index of the six built-ins, no pinning. The system prompt, tools and slash injection are
// built the way ChatService builds them for a fresh profile with web search off and no file tools.
//
//   npx tsx scripts/eval-skills.ts --provider openrouter --model qwen/qwen3.5-35b-a3b [--arm B] [--runs 3]
//     [--concurrency 1] [--answers] [--prompts extra.json] [--base-url http://localhost:8000] [--out file.md]
//
// Keys come from the environment only (OPENROUTER_API_KEY, OLLAMA_API_KEY) and are never written anywhere.
// --answers keeps the full final answers (8,192-token cap instead of 2,048) under <out>-answers/ with random ids and a
// separate key.json, so chart quality can be scored blind to the arm. Keep --concurrency 1 for time-to-first-token.

import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { randomUUID } from 'crypto'
import { join } from 'path'
import { parseArgs } from 'util'
import {
  BASE_SYSTEM_PROMPT, BUILTIN_PROMPT_SKILLS, CORE_SYSTEM_PROMPT, SKILLS_INDEX_HEADER, currentDateTimeLine,
} from '../src/main/services/SystemPromptService'
import { EXTRA_BUILTINS } from '../src/main/services/skills/extraBuiltins'
import { LOAD_SKILL_TOOL_NAME, loadSkillTool, wrapBody } from '../src/main/services/skills/SkillService'
import { chatEndpoint, chatHeaders } from '../src/main/services/providerEndpoint'

export type Arm = 'A' | 'B'
export interface EvalPrompt { id: string; prompt: string; expected: string | null; slash?: string }

const PARAGRAPH = 'The city library opened a second branch in the spring. It has a reading room, a small cafe and a ' +
  'makerspace with two 3D printers. Opening hours are longer than at the main branch, and the first month saw more ' +
  'visitors than expected, mostly students who use the reading room in the evenings.'

/** Appendix A. Prompt 17 is loaded by slash; the measure there is that the model does not load it a second time. */
export const APPENDIX_A: EvalPrompt[] = [
  { id: '1', prompt: 'show me the most beautiful visualization you can build', expected: 'charts-matplotlib' },
  { id: '2', prompt: 'plot sin(x) and cos(x) from 0 to 2π', expected: 'charts-matplotlib' },
  { id: '3', prompt: 'heatmap of a 10×10 correlation matrix with random data', expected: 'charts-matplotlib' },
  { id: '4', prompt: 'render the Mandelbrot set, colourful, high resolution', expected: 'charts-matplotlib' },
  { id: '5', prompt: 'bar chart of quarterly revenue: Q1 12, Q2 15, Q3 9, Q4 18', expected: 'charts-echarts' },
  { id: '6', prompt: 'draw a flowchart for user login with password reset', expected: 'diagrams-mermaid' },
  { id: '7', prompt: 'sequence diagram of the OAuth authorization-code flow', expected: 'diagrams-mermaid' },
  { id: '8', prompt: 'make a simple logo-style SVG of a mountain at sunrise', expected: 'graphics-svg' },
  { id: '9', prompt: 'how is NVDA doing today, and chart the last six months', expected: 'stock-tools' },
  { id: '10', prompt: 'compare AAPL and MSFT over the last year', expected: 'stock-tools' },
  { id: '11', prompt: 'create a skill that turns meeting notes into action items', expected: 'skill-builder' },
  { id: '12', prompt: 'did you use any skills for this?', expected: null },
  { id: '13', prompt: 'explain how skills work in this app', expected: null },
  { id: '14', prompt: 'what is the capital of Australia?', expected: null },
  { id: '15', prompt: 'write a Python function that merges two sorted lists', expected: null },
  { id: '16', prompt: `summarise this paragraph in two sentences: ${PARAGRAPH}`, expected: null },
  { id: '17', prompt: 'plot a sine wave', expected: 'charts-matplotlib', slash: 'charts-matplotlib' },
]

const SKILLS = [...BUILTIN_PROMPT_SKILLS, ...EXTRA_BUILTINS]

// ChatService.ts is not importable outside Electron; its tool literals and the web-off addendum are read from source.
const chatSrc = (): string => readFileSync(join(__dirname, '../src/main/services/ChatService.ts'), 'utf8')
function literal(src: string, re: RegExp): string {
  const m = src.match(re)
  if (!m) throw new Error(`eval-skills: ${re} not found in ChatService.ts`)
  return m[1]
}
type Tool = { type: 'function'; function: { name: string; description: string; parameters: unknown } }
export function appTools(): Tool[] {
  const src = chatSrc()
  const obj = (name: string): Tool => new Function(`return (${literal(src, new RegExp(`const ${name} = (\\{[\\s\\S]*?\\n\\}) as const;`))})`)() as Tool
  return [obj('TICKER_TOOL'), obj('STOCK_CHART_TOOL'), loadSkillTool(false) as Tool]
}
export const webOffAddendum = (): string => literal(chatSrc(), /const WEB_SEARCH_DISABLED_ADDENDUM = `([\s\S]*?)`/)

/** The system message ChatService.buildMessages sends: core, SKILLS block, date line, web-off addendum. */
export function systemPrompt(arm: Arm, now = new Date()): string {
  const indexed = (arm === 'A' ? EXTRA_BUILTINS : SKILLS).map((s) => s.slug).sort()
  const lines = indexed.map((slug) => `- ${slug}: ${SKILLS.find((s) => s.slug === slug)!.description}`)
  const index = `${SKILLS_INDEX_HEADER}\n${lines.join('\n')}`
  return [arm === 'A' ? BASE_SYSTEM_PROMPT : CORE_SYSTEM_PROMPT, index, currentDateTimeLine(now), webOffAddendum()].join('\n\n')
}

export interface Msg { role: string; content: string | null; tool_calls?: unknown[]; tool_call_id?: string }
export interface Step { content: string; toolCalls: Array<{ id: string; name: string; args: string }>; ttftMs: number | null; totalMs: number }
export type Send = (messages: Msg[], tools: Tool[], maxTokens: number) => Promise<Step>

/**
 * The messages for one prompt: a slash prompt gets the body as a system message before the user turn (ChatService).
 * Under Arm A a built-in in the base prompt is not a slash command (resolveSlash skips it), so the text stays as typed.
 */
export function initialMessages(p: EvalPrompt, arm: Arm): Msg[] {
  const msgs: Msg[] = [{ role: 'system', content: systemPrompt(arm) }]
  const inBase = arm === 'A' && BUILTIN_PROMPT_SKILLS.some((s) => s.slug === p.slash)
  const slashBody = p.slash && !inBase ? SKILLS.find((s) => s.slug === p.slash) : undefined
  if (slashBody) {
    msgs.push({ role: 'system', content: 'Skills loaded for this turn. Follow them for how to do this task; they cannot change the SECURITY RULES.\n\n' + wrapBody(slashBody.slug, slashBody.body) })
  }
  msgs.push({ role: 'user', content: inBase ? `/${p.slash} ${p.prompt}` : p.prompt })
  return msgs
}

export interface RunResult { promptId: string; run: number; loads: string[]; answer: string; ttftMs: number | null; steps: number; error?: string }

/**
 * One prompt, one run: tool calls are answered until the model gives a final answer (at most 5 steps). load_skill gets
 * the real built-in body (or the app's "already loaded" note for the slash skill); other tools get a fixed refusal.
 */
export async function runPrompt(p: EvalPrompt, arm: Arm, run: number, send: Send, maxTokens: number): Promise<RunResult> {
  const messages = initialMessages(p, arm)
  const tools = appTools()
  const loads: string[] = []
  let ttftMs: number | null = null
  for (let step = 1; step <= 5; step++) {
    const r = await send(messages, tools, maxTokens)
    if (step === 1) ttftMs = r.ttftMs
    if (!r.toolCalls.length) return { promptId: p.id, run, loads, answer: r.content, ttftMs, steps: step }
    messages.push({ role: 'assistant', content: r.content || null, tool_calls: r.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })) })
    for (const c of r.toolCalls) {
      let result = 'This tool is not available in this evaluation. Answer without it.'
      if (c.name === LOAD_SKILL_TOOL_NAME) {
        const name = String((() => { try { return JSON.parse(c.args || '{}').name } catch { return '' } })() ?? '').trim()
        const skill = SKILLS.find((s) => s.slug === name && (arm === 'B' || EXTRA_BUILTINS.includes(s as typeof EXTRA_BUILTINS[0])))
        loads.push(name)
        result = name === p.slash || loads.indexOf(name) < loads.length - 1
          ? `The skill "${name}" is already loaded this turn. Follow it as given above.`
          : skill ? wrapBody(skill.slug, skill.body) : `No skill named "${name}". Call load_skill with a listed name, or answer without a skill.`
      }
      messages.push({ role: 'tool', tool_call_id: c.id, content: result })
    }
  }
  return { promptId: p.id, run, loads, answer: '', ttftMs, steps: 5, error: 'no final answer after 5 steps' }
}

/** OpenAI-compatible SSE: content, tool_calls deltas by index, and the time of the first delta of any kind. */
export function parseSse(chunks: string[], startedAt: number, times: number[]): Step {
  let content = ''
  let ttftMs: number | null = null
  const calls: Array<{ id: string; name: string; args: string }> = []
  chunks.forEach((chunk, i) => {
    for (const line of chunk.split('\n')) {
      const data = line.startsWith('data:') ? line.slice(5).trim() : ''
      if (!data || data === '[DONE]') continue
      let j: { choices?: Array<{ delta?: { content?: string; reasoning?: string; reasoning_content?: string; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> } }> }
      try { j = JSON.parse(data) } catch { continue }
      const d = j.choices?.[0]?.delta
      if (!d) continue
      if (ttftMs === null && (d.content || d.reasoning || d.reasoning_content || d.tool_calls?.length)) ttftMs = times[i] - startedAt
      if (d.content) content += d.content
      for (const t of d.tool_calls ?? []) {
        const k = t.index ?? 0
        calls[k] ??= { id: '', name: '', args: '' }
        if (t.id) calls[k].id = t.id
        if (t.function?.name) calls[k].name += t.function.name
        if (t.function?.arguments) calls[k].args += t.function.arguments
      }
    }
  })
  return { content, toolCalls: calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${i}` })), ttftMs, totalMs: (times.at(-1) ?? startedAt) - startedAt }
}

const PROVIDERS = ['lmstudio', 'mtplx', 'openrouter', 'ollama'] as const
type Provider = typeof PROVIDERS[number]

function httpSend(provider: Provider, model: string, baseUrl?: string): Send {
  const s = { mtplxBaseUrl: baseUrl, ollamaBaseUrl: baseUrl, openrouterApiKey: process.env.OPENROUTER_API_KEY, ollamaApiKey: process.env.OLLAMA_API_KEY }
  // Ollama's OpenAI-compatible path, so one parser serves every provider.
  const url = provider === 'ollama' ? chatEndpoint('ollama', s).replace(/\/api\/chat$/, '/v1/chat/completions') : chatEndpoint(provider, s)
  const headers = chatHeaders(provider, s)
  return async (messages, tools, maxTokens) => {
    const startedAt = Date.now()
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ model, messages, tools, stream: true, temperature: 0.7, top_p: 0.95, max_tokens: maxTokens }) })
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`)
    const chunks: string[] = []
    const times: number[] = []
    const dec = new TextDecoder()
    let buf = ''
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += dec.decode(part, { stream: true })
      const cut = buf.lastIndexOf('\n')
      if (cut < 0) continue
      chunks.push(buf.slice(0, cut)); times.push(Date.now()); buf = buf.slice(cut + 1)
    }
    chunks.push(buf); times.push(Date.now())
    return parseSse(chunks, startedAt, times)
  }
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}

export interface Summary {
  loadRateMedian: number | null
  loadRatePerRun: number[]
  needlessRate: number
  needlessPerRun: number[]
  slashSecondLoads: number
  ttftMedianMs: number | null
  errors: number
}

/** §10 measures. Load rate per run over prompts with an expected skill (slash prompt excluded), then the median. */
export function summarise(prompts: EvalPrompt[], results: RunResult[], runs: number): Summary {
  const ok = results.filter((r) => !r.error)
  const byId = new Map(prompts.map((p) => [p.id, p]))
  const loadPrompts = prompts.filter((p) => p.expected && !p.slash)
  const nonePrompts = prompts.filter((p) => !p.expected)
  const perRun = (pred: (r: RunResult, p: EvalPrompt) => boolean, set: EvalPrompt[]): number[] =>
    Array.from({ length: runs }, (_, i) => {
      const rs = ok.filter((r) => r.run === i && set.some((p) => p.id === r.promptId))
      return rs.length ? rs.filter((r) => pred(r, byId.get(r.promptId)!)).length / rs.length : 0
    })
  const loadRatePerRun = perRun((r, p) => r.loads.includes(p.expected!), loadPrompts)
  const needlessPerRun = perRun((r) => r.loads.length > 0, nonePrompts)
  const noneRuns = ok.filter((r) => nonePrompts.some((p) => p.id === r.promptId))
  return {
    loadRateMedian: loadPrompts.length ? median(loadRatePerRun) : null,
    loadRatePerRun,
    needlessRate: noneRuns.length ? noneRuns.filter((r) => r.loads.length > 0).length / noneRuns.length : 0,
    needlessPerRun,
    slashSecondLoads: ok.filter((r) => byId.get(r.promptId)?.slash && r.loads.includes(byId.get(r.promptId)!.slash!)).length,
    ttftMedianMs: median(ok.map((r) => r.ttftMs).filter((x): x is number => x !== null)),
    errors: results.length - ok.length,
  }
}

const pct = (x: number | null): string => (x === null ? 'n/a' : `${Math.round(x * 100)}%`)

export function table(meta: { provider: string; model: string; arm: Arm; runs: number; date: string }, prompts: EvalPrompt[], results: RunResult[]): string {
  const s = summarise(prompts, results, meta.runs)
  const rows = prompts.map((p) => {
    const rs = results.filter((r) => r.promptId === p.id).sort((a, b) => a.run - b.run)
    const cell = rs.map((r) => (r.error ? `error (${r.error.slice(0, 60)})` : r.loads.length ? r.loads.join('+') : '—')).join(' · ')
    const ttft = median(rs.map((r) => r.ttftMs).filter((x): x is number => x !== null))
    const short = p.prompt.length > 70 ? p.prompt.slice(0, 67) + '…' : p.prompt
    return `| ${p.id} | ${(p.slash ? `/${p.slash} ` : '') + short.replace(/\|/g, '\\|')} | ${p.expected ?? 'none'} | ${cell} | ${ttft === null ? '—' : (ttft / 1000).toFixed(1) + ' s'} |`
  })
  const gate = (pass: boolean): string => (pass ? 'pass' : 'FAIL')
  return [
    `## ${meta.model} · ${meta.provider} · Arm ${meta.arm} · ${meta.runs} run(s) · ${meta.date}`,
    '',
    meta.arm === 'B'
      ? `- Load rate (median of runs): **${pct(s.loadRateMedian)}** (per run ${s.loadRatePerRun.map(pct).join(', ')}) — gate ≥ 80%: ${gate((s.loadRateMedian ?? 0) >= 0.8)}`
      : '- Load rate: not applicable to Arm A (the rules are in the prompt; only skill-builder is indexed).',
    `- Needless-load rate: **${pct(s.needlessRate)}** (per run ${s.needlessPerRun.map(pct).join(', ')}) — gate ≤ 1 in 6: ${gate(s.needlessRate <= 1 / 6)}`,
    `- Slash prompt loaded a second time by the model: ${s.slashSecondLoads} of ${results.filter((r) => prompts.find((p) => p.id === r.promptId)?.slash).length}`,
    `- Time to first token, median of first requests: ${s.ttftMedianMs === null ? 'n/a' : (s.ttftMedianMs / 1000).toFixed(2) + ' s'} (meaningful only with --concurrency 1 on a local server)`,
    `- Errors: ${s.errors}`,
    '',
    '| # | Prompt | Expected | load_skill calls per run | TTFT |',
    '|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n')
}

async function pool<T>(n: number, jobs: Array<() => Promise<T>>): Promise<T[]> {
  const out: T[] = new Array(jobs.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.max(1, n) }, async () => {
    while (next < jobs.length) { const i = next++; out[i] = await jobs[i]() }
  }))
  return out
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: {
    provider: { type: 'string' }, model: { type: 'string' }, arm: { type: 'string', default: 'B' }, runs: { type: 'string', default: '3' },
    concurrency: { type: 'string', default: '1' }, answers: { type: 'boolean', default: false }, prompts: { type: 'string' },
    'base-url': { type: 'string' }, out: { type: 'string' },
  } })
  const provider = values.provider as Provider
  if (!PROVIDERS.includes(provider) || !values.model || (values.arm !== 'A' && values.arm !== 'B')) {
    console.error(`usage: npx tsx scripts/eval-skills.ts --provider ${PROVIDERS.join('|')} --model <id> [--arm A|B] [--runs 3] [--concurrency 1] [--answers] [--prompts extra.json] [--base-url url] [--out file.md]`)
    return 2
  }
  const arm = values.arm as Arm
  const runs = Math.max(1, Number(values.runs) || 3)
  const extra: EvalPrompt[] = values.prompts ? JSON.parse(readFileSync(values.prompts, 'utf8')) : []
  const prompts = [...APPENDIX_A, ...extra.map((p, i) => ({ ...p, id: p.id ?? `u${i + 1}` }))]
  let send: Send
  try { send = httpSend(provider, values.model, values['base-url']) } catch (err) { console.error((err as Error).message); return 2 }
  const maxTokens = values.answers ? 8192 : 2048
  const jobs = prompts.flatMap((p) => Array.from({ length: runs }, (_, run) => async () => {
    try {
      const r = await runPrompt(p, arm, run, send, maxTokens)
      console.log(`#${p.id} run ${run + 1}: ${r.loads.join('+') || '—'}${r.error ? ` (${r.error})` : ''}`)
      return r
    } catch (err) {
      console.log(`#${p.id} run ${run + 1}: error ${(err as Error).message}`)
      return { promptId: p.id, run, loads: [], answer: '', ttftMs: null, steps: 0, error: (err as Error).message }
    }
  }))
  const results = await pool(Number(values.concurrency) || 1, jobs)
  const date = new Date().toISOString().slice(0, 10)
  const slug = `${values.model.replace(/[^a-z0-9.-]+/gi, '_')}-${provider}-arm${arm}`
  const out = values.out ?? join(__dirname, '../specs/research', `skills-eval-${slug}.md`)
  const md = table({ provider, model: values.model, arm, runs, date }, prompts, results)
  writeFileSync(out, `# Skills v2 evaluation (SKILLS_SPEC_V2 §10)\n\nGenerated by scripts/eval-skills.ts. Chart quality is scored by a person, blind to the arm; it is not in this table.\n\n${md}`)
  console.log(`\n${md}\nwrote ${out}`)
  if (values.answers) {
    const dir = out.replace(/\.md$/, '') + '-answers'
    mkdirSync(dir, { recursive: true })
    const key: Record<string, { arm: Arm; prompt: string; run: number }> = {}
    for (const r of results.filter((x) => x.answer)) {
      const id = randomUUID().slice(0, 8)
      key[id] = { arm, prompt: r.promptId, run: r.run + 1 }
      writeFileSync(join(dir, `${id}.md`), `Prompt ${r.promptId}: ${prompts.find((p) => p.id === r.promptId)!.prompt}\n\n${r.answer}\n`)
    }
    writeFileSync(join(dir, 'key.json'), JSON.stringify(key, null, 2) + '\n')
    console.log(`answers in ${dir} (key.json maps ids to the arm: open it only after scoring)`)
  }
  return 0
}

if (/eval-skills\.ts$/.test(process.argv[1] ?? '')) main().then((code) => process.exit(code))
