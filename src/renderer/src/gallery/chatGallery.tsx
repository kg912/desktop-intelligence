/// <reference types="vite/client" />
// Dev-only page for the browser preview (npx vite --config vite.preview.config.ts →
// http://localhost:5174/chatGallery.html?w=860): the real ChatArea fed by the fixed fixtures in chatFixtures.ts, measured
// by scripts/e2e/chat-scroll.mjs (specs/chat-renderer-rebuild.md Phase 0). Not part of the app build.
import ReactDOM from 'react-dom/client'
import '../styles/globals.css'
import { ChatArea } from '../components/layout/ChatArea'
import { ModelStoreProvider } from '../store/ModelStore'
import { completedMessages, streamingMessage, streamingBlocks } from '../signals/chatSignals'
import { chatFixtureMessages, streamingFixture, FIXTURE_PNG_BASE64 } from './chatFixtures'

;(window as any).api = new Proxy({
  renderMatplotlib: async () => ({ success: true, imageBase64: FIXTURE_PNG_BASE64 }),
  storePlot: async () => undefined,
  obsGetPrefs: async () => ({ observabilityEnabled: false, includeImages: false }),
  shellGetSettings: async () => ({ shell: false }),
  shellChatChanges: async () => [],
  onFsRunChanged: () => () => {},
  onSkillsChanged: () => () => {},
  getZoomLevel: () => 0,
  openExternal: async () => undefined,
}, { get: (t, k) => (t as any)[k] ?? (async () => undefined) })

const params = new URLSearchParams(location.search)
const width = Number(params.get('w') ?? 860)
if (params.get('stream') === '1') {
  // Stream into the tall turn's last answer at one signal write per frame (as useChat's flush does), for 60 s.
  const { completed, streaming } = streamingFixture()
  completedMessages.value = completed
  streamingMessage.value = streaming
  streamingBlocks.value = streaming.blocks!
  const words = 'The container stack closes deeper entries first, then emits the token and moves on. '.split(' ')
  let n = 0
  const t0 = performance.now()
  const tick = () => {
    const cur = streamingMessage.value!
    const blocks = cur.blocks!.map((b) => (b.type === 'answer' && b.isStreaming ? { ...b, content: b.content + (n % 40 === 39 ? '\n\n' : ' ') + words[n % words.length] } : b))
    n++
    streamingBlocks.value = blocks
    streamingMessage.value = { ...cur, blocks }
    if (performance.now() - t0 < 60_000) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
} else {
  completedMessages.value = chatFixtureMessages()
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <ModelStoreProvider>
    <div style={{ width, height: '100vh', display: 'flex', flexDirection: 'column', background: '#0f0f0f' }}>
      <ChatArea activeChatId="gallery" />
    </div>
  </ModelStoreProvider>,
)
