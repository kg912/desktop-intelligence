/**
 * specs/provider-settings.md U6 / section 4.2: the chat-send handler reads the system prompt from settings on every
 * send, and the request's model id is the one the renderer sends with the message (its selected model). ChatService
 * is replaced by a recorder; everything up to it is the real handler.
 */
import { describe, it, expect, vi } from 'vitest'
import { IPC_CHANNELS } from '../../../shared/types'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...a: any[]) => any>(),
  store: {} as Record<string, unknown>,
  sends: [] as { payload: any; modelId: string }[],
}))

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: any) => h.handlers.set(ch, fn), on: vi.fn(), removeHandler: vi.fn() },
  app: { getPath: () => '/mock/userData', getVersion: () => '0.0.0', isPackaged: false, on: vi.fn() },
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
  dialog: {},
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  Notification: class { static isSupported() { return false } show() {} },
  net: { fetch: vi.fn() },
  nativeImage: { createFromPath: () => ({}) },
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false }, electronApp: {}, optimizer: {} }))
vi.mock('../../services/SettingsStore', () => ({
  readSettings: () => ({ ...h.store }),
  writeSettings: (patch: Record<string, unknown>) => { Object.assign(h.store, patch) },
}))
// The LM Studio readiness gate (specs/lms-load-controls.md 6): ready here; its own tests are in services/lms.
vi.mock('../../services/lms', async () => {
  const { EventEmitter } = await import('events')
  return {
    lmsRuntime: Object.assign(new EventEmitter(), { ensureReady: async () => ({ ok: true }), observe: () => {}, getState: () => ({}), load: async () => ({ ok: true }) }),
    fetchLmsModels: async () => [], lmsModelInfo: async () => ({ format: null, tableBytes: null }), setLmsWarmUp: () => {}, setLmsServerStart: () => {},
  }
})
vi.mock('../../services/ChatService', () => ({
  chatService: { send: async (payload: any, modelId: string) => { h.sends.push({ payload, modelId }) }, abort: vi.fn() },
}))

import { registerIpcHandlers } from '../handlers'

const wc = { isDestroyed: () => false, send: vi.fn() }
registerIpcHandlers(() => wc as any)

const chatSend = (model: string) =>
  h.handlers.get(IPC_CHANNELS.CHAT_SEND)!({}, { model, thinkingMode: 'fast', messages: [{ role: 'user', content: 'hello' }] })

describe('chat send reads per send', () => {
  it('the saved system prompt (handlers.ts CHAT_SEND: readSettings per send, settings.systemPrompt prepended)', async () => {
    h.store.systemPrompt = 'first prompt'
    await chatSend('m')
    h.store.systemPrompt = 'second prompt'
    await chatSend('m')
    expect(h.sends.map((s) => s.payload.systemPrompt)).toEqual(['first prompt', 'second prompt'])
  })

  it('the model id is the one sent with the message (the renderer selected model), not a saved setting', async () => {
    h.sends.length = 0
    h.store.openrouterModel = 'saved/slug'
    await chatSend('a/one')
    await chatSend('b/two')
    expect(h.sends.map((s) => s.modelId)).toEqual(['a/one', 'b/two'])
  })

  // F11 / A11 (specs/agent-harness-reliability.md 5.11): the renderer owns custom instructions (global + per chat) and
  // sends them in payload.systemPrompt; the handler must not add the saved prompt a second time.
  it('custom instructions the renderer already sent are passed on once', async () => {
    h.sends.length = 0
    h.store.systemPrompt = 'Always answer in French.'
    await h.handlers.get(IPC_CHANNELS.CHAT_SEND)!({}, { model: 'm', thinkingMode: 'fast', systemPrompt: 'Always answer in French.\n\nPer chat: be brief.', messages: [{ role: 'user', content: 'hello' }] })
    const sent = String(h.sends[0].payload.systemPrompt)
    expect(sent).toBe('Always answer in French.\n\nPer chat: be brief.')
    expect(sent.split('Always answer in French.').length - 1).toBe(1)
  })
})
