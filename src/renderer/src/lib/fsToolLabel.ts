// Pill labels for the built-in file tools (spec 2.10, mockup 15 panel D).
// Pure: derived from the tool arguments and our own result formats
// (fs_read's fixed header, the unified diff, the broker's fixed sentences).

import { FS_TOOL_NAME_LIST, displayPath } from '../../../shared/fsAccess'
import { isShellTool } from './shellResult'

export type FsPillIcon = 'read' | 'edit' | 'search' | 'list' | 'access' | 'web' | 'shell'

export interface FsPillLabel {
  icon: FsPillIcon
  text: string
  added?: number
  removed?: number
  status?: 'granted' | 'denied' | 'no answer'
}

const FS_NAMES = new Set(FS_TOOL_NAME_LIST)
export const isFsTool = (name: string | undefined): boolean => !!name && FS_NAMES.has(name)
const isWebFetch = (name: string | undefined): boolean => !!name && name.replace(/^builtin__/, '') === 'web_fetch'
/** Tools that get a pill label: the file tools and web_fetch (agent parity part 2, 3.4). */
export const isLabelledTool = (name: string | undefined): boolean => isFsTool(name) || isWebFetch(name) || isShellTool(name?.replace(/^builtin__/, ''))

/** "Read docs.example.com/guide" — host and path, no query; long paths cut. */
function webFetchLabel(url: unknown): string {
  try {
    const u = new URL(str(url))
    const path = u.pathname.replace(/\/+$/, '')
    return `Read ${u.host}${path.length > 41 ? `${path.slice(0, 41)}…` : path}`
  } catch {
    return 'Read a web page'
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
function base(path: unknown, fallback: string): string {
  const p = str(path).replace(/\/+$/, '')
  if (str(path) === '/') return '/'
  return p.split('/').at(-1) || fallback
}

export function diffCounts(diff: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++') || l.startsWith('---')) continue
    if (l.startsWith('+')) added++
    else if (l.startsWith('-')) removed++
  }
  return { added, removed }
}

// The broker's result sentences (FsAccessBroker.ts), matched by their fixed openings.
function accessStatus(text: string): FsPillLabel['status'] {
  if (!text) return undefined
  if (text.startsWith('Access granted') || text.includes(' is already accessible (')) return 'granted'
  if (text.startsWith('No answer from the user.')) return 'no answer'
  return 'denied'
}

export function fsToolLabel(
  name: string,
  args: Record<string, unknown> = {},
  result: { formattedContent?: string; toolDiff?: string; added?: number; removed?: number } = {}
): FsPillLabel {
  const out = result.formattedContent ?? ''
  const toolName = name.replace(/^builtin__/, '') // a multi-agent worker's name for the same tool
  switch (toolName) {
    case 'web_fetch':
      return { icon: 'web', text: webFetchLabel(args.url) }
    // Agent shell (U22): a worker's shell calls; the chat has its own block (ShellBlock).
    case 'bash': {
      const exit = /^exit (\d+|signal) in /m.exec(out)
      const what = str(args.description) || str(args.command).slice(0, 60)
      return { icon: 'shell', text: `Ran: ${what}${exit ? ` · exit ${exit[1]}` : ''}` }
    }
    case 'bash_output': return { icon: 'shell', text: `Read job ${str(args.job_id)}` }
    case 'bash_kill': return { icon: 'shell', text: `Stopped job ${str(args.job_id)}` }
    case 'bash_request_network': return { icon: 'shell', text: 'Asked for network access' }
    case 'pty_start': return { icon: 'shell', text: `Opened a terminal: ${str(args.description) || str(args.command).slice(0, 60)}` }
    case 'pty_write': return { icon: 'shell', text: `Typed into terminal ${str(args.pty_id)}` }
    case 'pty_read': return { icon: 'shell', text: `Read terminal ${str(args.pty_id)}` }
    case 'pty_close': return { icon: 'shell', text: `Closed terminal ${str(args.pty_id)}` }
    case 'fs_read': {
      const head = out.split('\n')[0]
      const range = head.match(/ — lines (\d+)–(\d+) of \d+\. /)
      const detail = range ? ` · lines ${range[1]}–${range[2]}` : head.includes(' — 0 lines. ') ? ' · empty' : ''
      return { icon: 'read', text: `Read ${base(args.path, 'file')}${detail}` }
    }
    case 'fs_edit':
    case 'fs_write': {
      const verb = toolName === 'fs_edit' ? 'Edited' : 'Wrote'
      const counts = result.toolDiff ? diffCounts(result.toolDiff) : result.added !== undefined ? { added: result.added, removed: result.removed ?? 0 } : null
      if (!counts) return { icon: 'edit', text: `${verb} ${base(args.path, 'file')}` }
      const { added, removed } = counts
      return { icon: 'edit', text: `${verb} ${base(args.path, 'file')} · +${added} −${removed}`, added, removed }
    }
    // H10: a rename and a delete.
    case 'fs_move':
      return { icon: 'edit', text: `Moved ${base(args.from, 'file')} to ${base(args.to, 'file')}` }
    case 'fs_delete':
      return { icon: 'edit', text: `Deleted ${base(args.path, 'file')}` }
    case 'fs_grep':
      return { icon: 'search', text: `Searched "${str(args.pattern)}" in ${base(args.path, 'folder')}/` }
    case 'fs_glob':
      return { icon: 'search', text: `Found ${str(args.pattern)} in ${base(args.path, 'folder')}/` }
    case 'fs_list': {
      const b = base(args.path, 'folder')
      return { icon: 'list', text: b === '/' ? 'Listed /' : `Listed ${b}/` }
    }
    default: {
      const p = str(args.path)
      return { icon: 'access', text: `Requested access to ${displayPath(p, '', 40)}`, status: accessStatus(out) }
    }
  }
}

/** A multi-agent worker's tool row (multi-agent file access spec 3.11 item 4): the pill label for a built-in file tool,
 *  else null. The path and edit counts Electron attached to tool_done win over the args preview, which may be cut. */
export function workerFsLabel(item: {
  tool: string
  server: string
  argsPreview: string
  done?: { resultPreview: string; fs?: { path: string; added?: number; removed?: number } }
}): FsPillLabel | null {
  if (item.server !== 'builtin' || !isLabelledTool(item.tool)) return null
  let args: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(item.argsPreview)
    if (parsed && typeof parsed === 'object') args = parsed
  } catch {
    /* a preview cut mid-way: rely on Electron's summary */
  }
  const fs = item.done?.fs
  return fsToolLabel(item.tool, fs ? { ...args, path: fs.path } : args, { formattedContent: item.done?.resultPreview, added: fs?.added, removed: fs?.removed })
}
