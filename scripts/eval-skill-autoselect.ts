// Auto-select false-positive eval (SKILLS spec §13 phase 5). Uses the same model the app embeds with
// (Xenova/all-MiniLM-L6-v2, mean pooling, normalised) and the same embedding text (name: description + triggers).
// Run: npx tsx scripts/eval-skill-autoselect.ts   (downloads the public model to the OS temp folder on first run)
// Prints, per threshold: false positives on prompts that should load nothing, wrong picks, and recall.
import { tmpdir } from 'os'
import { join } from 'path'
import { BUILTIN_PROMPT_SKILLS } from '../src/main/services/SystemPromptService'

const SKILLS = [
  ...BUILTIN_PROMPT_SKILLS.map((s) => ({ slug: s.slug, text: `${s.slug}: ${s.description}` })),
  { slug: 'weekly-report', text: 'weekly-report: Use when the user pastes meeting notes or tickets and wants a weekly status report.' },
  { slug: 'meeting-minutes', text: 'meeting-minutes: Use when the user wants meeting minutes with decisions and action items.' },
  { slug: 'release-notes', text: 'release-notes: Use when the user wants release notes from a list of merged changes.' },
]
// [prompt, acceptable skills ([] = should load nothing)]
const CASES: Array<[string, string[]]> = [
  ['Plot monthly revenue for the table above as a bar chart with a trend line.', ['charts-matplotlib', 'charts-echarts']],
  ['Make a pie chart of our market share by region.', ['charts-echarts', 'charts-matplotlib']],
  ['Visualize the loss curve over 50 epochs.', ['charts-matplotlib']],
  ['Draw a sequence diagram of the login flow between browser, API and database.', ['diagrams-mermaid']],
  ['Sketch the architecture of the worker and the vector store as a flowchart.', ['diagrams-mermaid']],
  ['Create a mind map of machine learning topics.', ['diagrams-mermaid']],
  ['Draw a simple icon of a rocket as an SVG.', ['graphics-svg']],
  ["What's NVDA trading at right now?", ['stock-tools']],
  ['Show me the Apple stock price chart for the last year.', ['stock-tools', 'charts-matplotlib']],
  ['Turn these notes into the Friday status update: login done, billing in progress.', ['weekly-report']],
  ['Write meeting minutes: Alice and Bob agreed to ship v2 Friday.', ['meeting-minutes']],
  ['Write release notes for these merged PRs: fix crash, add dark mode.', ['release-notes']],
  ['What is the capital of France?', []],
  ['Explain the math behind transformer self-attention.', []],
  ['Write a Rust async file watcher using tokio.', []],
  ['Compare RLHF vs DPO for fine-tuning LLMs.', []],
  ['Summarise this email in two sentences.', []],
  ['How do I centre a div in CSS?', []],
  ['Translate "good morning" into Japanese.', []],
  ['Debug this Python error: KeyError in my dict lookup.', []],
  ['Give me a recipe for banana bread.', []],
  ['Design a RAG pipeline for a 10M-document corpus.', []],
]

async function main(): Promise<void> {
  const { pipeline, env } = await import('@xenova/transformers')
  env.cacheDir = join(tmpdir(), 'di-eval-models')
  const p = (await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2')) as unknown as (t: string, o: object) => Promise<{ data: Float32Array }>
  const vec = async (t: string) => Array.from((await p(t, { pooling: 'mean', normalize: true })).data)
  const sk = await Promise.all(SKILLS.map(async (s) => ({ ...s, v: await vec(s.text) })))
  const scored = await Promise.all(CASES.map(async ([prompt, ok]) => {
    const q = await vec(prompt)
    const s = sk.map((x) => ({ slug: x.slug, score: x.v.reduce((a, b, i) => a + b * q[i], 0) })).sort((a, b) => b.score - a.score)
    return { prompt, ok, s }
  }))
  console.log('threshold | false positives (should load nothing) | wrong picks | recall (right skill picked)')
  for (const t of [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65]) {
    let fp = 0, wrong = 0, hit = 0
    const neg = scored.filter((c) => !c.ok.length).length
    for (const c of scored) {
      const picks = c.s.filter((x) => x.score >= t).slice(0, 2).map((x) => x.slug)
      if (!c.ok.length) { if (picks.length) fp++; continue }
      if (picks.some((x) => !c.ok.includes(x))) wrong++
      if (picks.some((x) => c.ok.includes(x))) hit++
    }
    const pos = scored.length - neg
    console.log(`${t.toFixed(2)}      | ${fp}/${neg}                                      | ${wrong}/${pos}        | ${hit}/${pos}`)
  }
  console.log('\nTop score per prompt:')
  for (const c of scored) console.log(`${c.s[0].score.toFixed(2)} ${c.s[0].slug.padEnd(18)} ${c.ok.length ? '+' : '-'} ${c.prompt}`)
}
void main()
