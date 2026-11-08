// The exfiltration guard's notice (docs/exfiltration-guard.md "What the dialog offers"): one banner and the call's full
// arguments, shown by every surface that answers a guard request (the permission dialog and the multi-agent dock).
import type { McpToolPermissionRequest } from '../../../../shared/types'
import { displayPath } from '../../../../shared/fsAccess'
import { isFsTool } from '../../lib/fsToolLabel'
import { DiffView } from './DiffView'

export function ExfilNotice({ request }: { request: McpToolPermissionRequest }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p data-testid="exfil-banner" className="text-xs text-red-300 bg-red-950/30 border border-red-900/50 rounded-lg px-3 py-2">
        {request.agent ? 'This agent' : 'This chat'} has read files from your folders. This call can send data off your computer.
      </p>
      <pre data-testid="exfil-args" className="text-xs font-mono text-content-secondary bg-black/40 rounded-lg px-3 py-2.5 overflow-auto max-h-56 border border-surface-border/50 whitespace-pre-wrap break-words">
        {JSON.stringify(request.args, null, 2)}
      </pre>
    </div>
  )
}

/** A built-in file edit (fs_edit / fs_write) awaiting approval: its path and the diff, as in the edit dialog. */
export const isFsEditRequest = (request: McpToolPermissionRequest): boolean => request.serverName === 'fs' && isFsTool(request.toolName)

export function FsEditNotice({ request }: { request: McpToolPermissionRequest }) {
  const path = String(request.args.path ?? '')
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div data-testid="fs-edit-path" title={path} className="font-mono text-[12px] text-content-primary bg-black/35 rounded-[7px] px-2.5 py-1.5 truncate" style={{ border: '0.5px solid rgba(255,255,255,0.09)' }}>
        {displayPath(path, '', 60)}
      </div>
      {typeof request.args.diff === 'string' && request.args.diff && <DiffView diff={request.args.diff} maxHeight={150} />}
    </div>
  )
}
