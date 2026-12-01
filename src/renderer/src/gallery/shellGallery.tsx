/// <reference types="vite/client" />
// Dev-only page for the browser preview (npx vite --config vite.preview.config.ts →
// http://localhost:5174/shellGallery.html): the chat's shell surfaces with the data of
// specs/designs/agent-shell-v2-mockups.html screen 6. Not part of the app build.
import ReactDOM from 'react-dom/client'
import '../styles/globals.css'
import { ChatShellBlock } from '../components/chat/ShellBlock'
import { ShellPaneHost } from '../components/chat/ShellPane'
import { ToolCallNotification } from '../components/chat/ToolCallNotification'
import { ShellChatPanel } from '../components/chat/ShellChatPanel'
import { ChatIdCtx } from '../components/layout/ChatArea'
import type { MessageBlock } from '../../../shared/types'

type Block = Extract<MessageBlock, { type: 'search' }>
const now = Date.now()
;(window as any).api = new Proxy({
  shellGetSettings: async () => ({ shell: true }),
  shellJobs: async () => [{ id: 'j1', command: 'npm run dev', state: 'running', startedAt: now - 180_000 }, { id: 'j2', command: 'npm run build', state: 'exited 0', startedAt: now - 60_000 }],
  shellKillJob: async () => ({ ok: true, text: '' }),
  shellChatChanges: async () => [{ path: '/Users/you/projects/app/src/parser.ts', created: false, added: 1, removed: 1, agents: ['chat'], reverted: false, changes: [{ seq: 1, agentId: 'chat', state: 'commit', diff: '--- a\n+++ b\n@@ -1 +1 @@\n-depth + 1\n+depth\n' }] }],
  shellRevertCommand: async () => ({ reverted: ['/Users/you/projects/app/src/parser.ts'], skipped: [] }),
  onFsRunChanged: () => () => {},
}, { get: (t, k) => (t as any)[k] ?? (async () => undefined) })

const fail = Array.from({ length: 40 }, (_, i) => ` ✓ src/parser/case${i}.test.ts`).join('\n')
const blocks: Block[] = [
  { id: 'a', type: 'search', query: 'bash', toolName: 'bash', phase: 'searching', toolArgs: { command: 'npm test -- --run src/parser', description: 'Run the parser tests' }, liveOutput: ' RUN  v3.2\n ✓ src/parser/a.test.ts\n', startedAt: now },
  { id: 'b', type: 'search', query: 'bash', toolName: 'bash', phase: 'done', callId: 'k1', startedAt: now, endedAt: now + 4200, shellIsolation: 'vm', toolArgs: { command: 'npm test -- --run src/parser', description: 'Run the parser tests' },
    formattedContent: `exit 1 in /work/app\n${fail}\n FAIL  src/parser.test.ts > parses nested lists\n Tests  1 failed | 41 passed (42)\n` },
  { id: 'c', type: 'search', query: 'bash', toolName: 'bash', phase: 'done', callId: 'k2', startedAt: now, endedAt: now + 3900, shellIsolation: 'vm', toolArgs: { command: "sed -i 's/depth + 1/depth/' src/parser.ts && npm test -- --run src/parser", description: 'Apply the fix and run the tests again' },
    formattedContent: 'exit 0 in /work/app\n Tests  42 passed (42)\n[applied to /Users/you/projects/app: 0 created, 1 modified, 0 deleted]\n[refused: .git/config (git configuration, hooks and Claude Code settings are never applied)]\n' },
  { id: 'd', type: 'search', query: 'bash', toolName: 'bash', phase: 'done', callId: 'k3', shellIsolation: 'seatbelt', toolArgs: { command: 'npm run dev', description: 'Start the dev server', background: true },
    formattedContent: 'Started job j1 (Start the dev server). Read its output with bash_output { "job_id": "j1" }; stop it with bash_kill.\n' },
  { id: 'e', type: 'search', query: 'bash', toolName: 'bash', phase: 'done', toolArgs: { command: 'git push origin main', description: 'Push' }, formattedContent: 'Denied by your rule "git push *". Do not retry this command.' },
  // v3 (scripts/e2e/shell-motion.mjs): a 30,000-character output for the pane's first-paint budget.
  { id: 'f', type: 'search', query: 'bash', toolName: 'bash', phase: 'done', callId: 'k4', startedAt: now, endedAt: now + 900, shellIsolation: 'vm', toolArgs: { command: 'cat build.log', description: 'Read the build log' },
    formattedContent: `exit 0 in /work/app\n${Array.from({ length: 600 }, (_, i) => `line ${String(i).padStart(4, '0')} ${'x'.repeat(39)}`).join('\n')}\n` },
]

ReactDOM.createRoot(document.getElementById('root')!).render(
  <ChatIdCtx.Provider value="c1">
    <ShellPaneHost>
    <div style={{ padding: 20, background: '#0f0f0f', minHeight: '100vh' }}>
      <div style={{ maxWidth: 760, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div data-testid="search-sample"><ToolCallNotification phase="done" query="kratos" toolName="brave_web_search" results={[{ title: 'A', url: 'https://example.com/a' }]} formattedContent="x" /></div>
        {blocks.map((b) => <ChatShellBlock key={b.id} block={b} />)}
        <ShellChatPanel chatId="c1" />
      </div>
    </div>
    </ShellPaneHost>
  </ChatIdCtx.Provider>,
)
