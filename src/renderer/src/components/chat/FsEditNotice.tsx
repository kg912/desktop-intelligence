// A built-in file edit awaiting approval, shown by the multi-agent dock, graph and focus views.
import type { McpToolPermissionRequest } from '../../../../shared/types'
import { displayPath } from '../../../../shared/fsAccess'
import { isFsTool } from '../../lib/fsToolLabel'
import { DiffView } from './DiffView'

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
