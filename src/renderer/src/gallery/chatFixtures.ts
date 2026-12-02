// Fixed, neutral chat data for the chat gallery (chatGallery.tsx) and the row-model tests: 60+ messages, one very tall
// agentic turn (thinking rows, a tool rail, three merged shell groups of three blocks with long output, two matplotlib
// charts, one ECharts option, one Mermaid diagram, long markdown with code) and a divider (specs/chat-renderer-rebuild.md
// Phase 0). Pure data: no window, no React.
import type { Message } from '../components/chat/MessageBubble'
import type { MessageBlock } from '../../../shared/types'

/** A 64×36 PNG (dark with a red diagonal), standing in for matplotlib output. */
export const FIXTURE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAzUlEQVR4nNXPwRHCMAxEURehVjjQfy30QZjPAZgk2I4srXZ00un9ZtX2uN8+r2V7BvZDLxawq9/+BQKO6Ew64JzORAN66EwxoF9vagFDdKYSMEFn+QHTdJYZcJHO0gJc9JYS4EVnoQG+dBYUsILOIgLW6W11wFI6WxUQQGf+AWF05hkQTGduASl6cwnIorNLAbl0NhmgQGczATp6Gw2QorPeAEE6+x8gS2dnAeJ0dhhQQm+7AVXo7CugFp29AyrS2Sugrn5bq0tnrS6dPQHOXChIDhJfVwAAAABJRU5ErkJggg=='

type SearchBlock = Extract<MessageBlock, { type: 'search' }>
const T0 = 1_700_000_000_000

const msg = (id: string, role: Message['role'], content: string, blocks?: MessageBlock[]): Message => ({
  id, role, content, stats: null, isThinking: false, isStreaming: false, isSearching: false, error: null, ...(blocks ? { blocks } : {}),
})

const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => ` ✓ src/${tag}/case${String(i).padStart(3, '0')}.test.ts (${(i % 9) + 1} tests)`).join('\n')

function shell(id: string, description: string, command: string, outLines: number, ms: number): SearchBlock {
  return {
    id, type: 'search', query: 'bash', toolName: 'bash', phase: 'done', callId: `call-${id}`, shellIsolation: 'vm',
    startedAt: T0, endedAt: T0 + ms, toolArgs: { command, description },
    formattedContent: `exit 0 in /work/project\n${lines(outLines, id)}\n Tests  ${outLines} passed (${outLines})\n`,
  }
}

function shellGroup(prefix: string): SearchBlock[] {
  return [
    shell(`${prefix}-1`, 'Install dependencies', 'npm ci', 40, 4200),
    shell(`${prefix}-2`, 'Run the unit tests', 'npm test -- --run src/parser', 60, 6100),
    shell(`${prefix}-3`, 'Build the bundle', 'npm run build', 30, 3300),
  ]
}

const LONG_MD = (n: number) => `## Section ${n}: how the parser handles nesting

The parser walks the token stream once and keeps a stack of open containers. Each container records the column where
it started, so a dedent closes exactly the containers whose column is greater than the new line's indentation.

- Lists close when a line starts left of their marker column.
- Block quotes close on a line without the \`>\` marker, unless the line is a lazy continuation.
- Fenced code ignores everything until a matching fence of at least the same length.

\`\`\`ts
export function closeContainers(stack: Container[], column: number): Container[] {
  while (stack.length > 0 && stack[stack.length - 1].column > column) {
    const done = stack.pop()!
    done.end = done.lastLine
  }
  return stack
}
\`\`\`

| Case | Before | After |
|------|--------|-------|
| nested list | 3 ms | 1 ms |
| deep quote | 9 ms | 2 ms |
| long fence | 4 ms | 4 ms |

> A container never reopens. Once closed, later lines that look like its continuation start a new container instead.

Paragraph ${n} ends here with a short summary of the trade-offs: one pass, constant memory per open container, and no
backtracking.`

const ECHARTS = JSON.stringify({
  title: { text: 'Build time by step' },
  xAxis: { type: 'category', data: ['install', 'lint', 'test', 'build', 'package'] },
  yAxis: { type: 'value' },
  series: [{ type: 'bar', data: [42, 12, 61, 33, 18] }],
}, null, 2)

const MERMAID = `flowchart LR
  A[Read tokens] --> B{Open container?}
  B -->|yes| C[Push]
  B -->|no| D[Close deeper]
  C --> E[Emit]
  D --> E`

const MPL = (title: string) => `import matplotlib.pyplot as plt
xs = list(range(20))
plt.plot(xs, [x * x for x in xs])
plt.title('${title}')`

/** The very tall agentic turn: every rail kind, three shell groups, charts and long markdown. */
function tallTurn(id: string): Message {
  const b: MessageBlock[] = [
    { id: `${id}-t1`, type: 'thinking', content: 'The user wants the parser fixed. First read the failing test, then reproduce it.\n'.repeat(6) },
    shell(`${id}-solo`, 'Run the failing test', 'npx vitest run src/parser -t nesting', 25, 1800),
    { id: `${id}-s1`, type: 'search', query: 'parser nesting bug', toolName: 'brave_web_search', phase: 'done', results: [{ title: 'CommonMark spec: container blocks', url: 'https://spec.commonmark.org/0.31.2/#container-blocks' }, { title: 'Lazy continuation lines', url: 'https://spec.commonmark.org/0.31.2/#lazy-continuation-line' }], formattedContent: 'results' },
    { id: `${id}-s2`, type: 'search', query: 'markdown list dedent', toolName: 'brave_web_search', phase: 'done', results: [{ title: 'List items', url: 'https://spec.commonmark.org/0.31.2/#list-items' }], formattedContent: 'results' },
    { id: `${id}-t2`, type: 'thinking', content: 'Search confirms the dedent rule. Now run the tests in the sandbox.\n'.repeat(3) },
    ...shellGroup(`${id}-g1`),
    { id: `${id}-f1`, type: 'search', query: 'fs_read', toolName: 'fs_read', phase: 'done', toolArgs: { path: '/work/project/src/parser.ts' }, formattedContent: '1\texport function parse() {}\n' },
    { id: `${id}-t3`, type: 'thinking', content: 'The failure is in closeContainers: it compares with >= instead of >.\n'.repeat(4) },
    { id: `${id}-a1`, type: 'answer', isStreaming: false, content: `${LONG_MD(1)}\n\n\`\`\`matplotlib\n${MPL('Parse time before')}\n\`\`\`\n\n${LONG_MD(2)}` },
    ...shellGroup(`${id}-g2`),
    { id: `${id}-t4`, type: 'thinking', content: 'Tests pass. Summarise with a chart and a diagram.\n'.repeat(5) },
    ...shellGroup(`${id}-g3`),
    { id: `${id}-a2`, type: 'answer', isStreaming: false, content: `${LONG_MD(3)}\n\n\`\`\`echarts\n${ECHARTS}\n\`\`\`\n\n\`\`\`mermaid\n${MERMAID}\n\`\`\`\n\n\`\`\`matplotlib\n${MPL('Parse time after')}\n\`\`\`\n\n${LONG_MD(4)}` },
  ]
  return msg(id, 'assistant', '', b)
}

function shortTurn(i: number): Message {
  const blocks: MessageBlock[] = [
    { id: `a${i}-t`, type: 'thinking', content: `Short reasoning for question ${i}.\n`.repeat(2) },
    { id: `a${i}-a`, type: 'answer', isStreaming: false, content: `Answer ${i}. The change is small: keep the stack, compare with a strict greater-than, and add a test for the dedent case.\n\n- one\n- two\n- three` },
  ]
  return msg(`a${i}`, 'assistant', '', blocks)
}

/** 64 messages: 30 short exchanges, a divider, then the tall turn. */
export function chatFixtureMessages(): Message[] {
  const out: Message[] = []
  for (let i = 0; i < 30; i++) {
    out.push(msg(`u${i}`, 'user', `Question ${i}: why does the parser close the list on line ${i + 3}?`))
    out.push(shortTurn(i))
  }
  out.push(msg('div1', 'divider', 'Switched to agent mode'))
  out.push(msg('u-tall', 'user', 'Fix the nesting bug in /work/project/src/parser.ts and show the timings.'))
  out.push(tallTurn('tall'))
  out.push(msg('u-last', 'user', 'Thanks. Anything else to check?'))
  out.push(msg('a-last', 'assistant', '', [{ id: 'a-last-a', type: 'answer', isStreaming: false, content: 'Nothing else: the suite is green and the build is unchanged.' }]))
  return out
}

/** The tall turn as a streaming message (its last answer block still open), for the gallery's ?stream=1 mode. */
export function streamingFixture(): { completed: Message[]; streaming: Message } {
  const all = chatFixtureMessages()
  const tallAt = all.findIndex((m) => m.id === 'tall')
  const tall = all[tallAt]
  const blocks = tall.blocks!.map((b) => (b.type === 'answer' && b.id === 'tall-a2' ? { ...b, isStreaming: true } : b))
  return { completed: all.slice(0, tallAt), streaming: { ...tall, isStreaming: true, blocks } }
}
