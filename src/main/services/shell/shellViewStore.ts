// Worker shell call views (specs/agent-shell-v3.md 3.7, V13): the main process keeps each worker shell call's
// structured view in a per-run ring file, so a finished or resumed run still shows full commands and output.
// <shell folder>/views/<chatId>/<runId>.json, at most 2 MB (oldest views dropped), written atomically, one writer
// per run at a time; deleted with its chat. Holds only what the model already got (capped), never environment values.

import { join } from 'path'
import { randomBytes } from 'crypto'
import { rawFs } from './rawFs'
import type { ShellCallView } from '../../../shared/shellView'
const fsp = rawFs.promises

export const VIEW_TEXT_CAP = 30_000
const RING_BYTES = 2 * 1024 * 1024
const ID = /^[A-Za-z0-9._-]{1,128}$/

export interface StoredView { agentId: string; view: ShellCallView }

const capText = (t: string): string => {
  if (t.length <= VIEW_TEXT_CAP) return t
  const half = VIEW_TEXT_CAP / 2
  return `${t.slice(0, half)}\n[... ${t.length - VIEW_TEXT_CAP} characters omitted ...]\n${t.slice(-half)}`
}

export class ShellViewStore {
  private readonly chains = new Map<string, Promise<unknown>>()

  constructor(private readonly dir: string, private readonly maxBytes = RING_BYTES) {}

  private file(chatId: string, runId: string): string {
    if (!ID.test(chatId) || !ID.test(runId) || chatId.startsWith('.') || runId.startsWith('.')) throw new Error('Invalid id for the shell view store.')
    return join(this.dir, chatId, `${runId}.json`)
  }

  async list(chatId: string, runId: string): Promise<StoredView[]> {
    const f = this.file(chatId, runId)
    return fsp.readFile(f, 'utf8').then((t) => JSON.parse(t) as StoredView[], () => [])
  }

  /** Serialized per run: read, add, drop the oldest until the file fits, write to a temp file and rename. */
  append(chatId: string, runId: string, agentId: string, view: ShellCallView): Promise<void> {
    let f: string
    try { f = this.file(chatId, runId) } catch (e) { return Promise.reject(e) }
    if (!ID.test(agentId)) return Promise.reject(new Error('Invalid id for the shell view store.'))
    const prev = this.chains.get(f) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(async () => {
      const views = [...(await this.list(chatId, runId)), { agentId, view: { ...view, text: capText(view.text) } }]
      let body = JSON.stringify(views)
      while (Buffer.byteLength(body) > this.maxBytes && views.length > 1) { views.shift(); body = JSON.stringify(views) }
      await fsp.mkdir(join(this.dir, chatId), { recursive: true, mode: 0o700 })
      const tmp = `${f}.${randomBytes(4).toString('hex')}.tmp`
      await fsp.writeFile(tmp, body, { mode: 0o600 })
      await fsp.rename(tmp, f)
    })
    this.chains.set(f, next)
    return next
  }

  async removeChat(chatId: string): Promise<void> {
    if (!ID.test(chatId) || chatId.startsWith('.')) return
    await fsp.rm(join(this.dir, chatId), { recursive: true, force: true })
  }
}
