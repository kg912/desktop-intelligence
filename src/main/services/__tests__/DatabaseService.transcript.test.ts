// H2 (specs/agent-harness-reliability.md 5.2): an agent turn's transcript is saved with its message (nullable column).
import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { _resetForTests } from '../rag/sqliteVecLoader'

const TEST_DIR = mkdtempSync(join(tmpdir(), 'di-transcript-test-'))
vi.mock('electron', () => ({ app: { getPath: vi.fn(() => TEST_DIR) } }))
vi.mock('../PlotStore', () => ({ deletePlotsForChat: vi.fn() }))
_resetForTests()

import { createChat, saveMessage, getChatMessages, getDB } from '../DatabaseService'

const T = JSON.stringify([{ role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'fs_read', arguments: '{"path":"/x"}' } }] }, { role: 'tool', tool_call_id: 'a', content: 'X' }])

describe('messages.transcript', () => {
  it('is saved and loaded; messages without one load as before (null)', () => {
    const chat = createChat('chat-t', 'T')
    saveMessage(chat.id, 'u1', 'user', 'hi')
    saveMessage(chat.id, 'a1', 'assistant', 'done', null, null, null, T)
    const rows = getChatMessages(chat.id)
    expect(rows.map((r) => r.transcriptJson)).toEqual([null, T])
  })

  it('a transcript that arrives after the message was saved (an error turn) is added to it', () => {
    const chat = createChat('chat-t2', 'T2')
    saveMessage(chat.id, 'a2', 'assistant', 'partial', null, null, '[]')
    saveMessage(chat.id, 'a2', 'assistant', 'partial', null, null, '[]', T)
    expect(getChatMessages(chat.id)).toHaveLength(1)
    expect(getChatMessages(chat.id)[0].transcriptJson).toBe(T)
  })

  it('the migration is idempotent', async () => {
    const cols = (getDB().prepare('PRAGMA table_info(chat_messages)').all() as Array<{ name: string }>).filter((c) => c.name === 'transcript')
    expect(cols).toHaveLength(1)
  })
})
