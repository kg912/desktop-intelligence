// Under a chat's messages (spec 3.9 v2, mockup screen 6): the shell's background jobs with Stop, and the chat's
// "Changes made by commands" with Undo (FsRunChangesPanel over the chat's own journal entries). Nothing shows when
// there are no jobs and no changes; jobs are polled only while the shell is on.
import { useEffect, useState } from 'react'
import { FsRunChangesPanel } from './FsRunChangesPanel'

type Job = { id: string; command: string; state: string; startedAt: number }
const POLL_MS = 3000

function age(ms: number): string {
  const m = Math.floor(ms / 60_000)
  return m < 1 ? 'just now' : `${m} min`
}

export function ShellChatPanel({ chatId }: { chatId: string }) {
  const [on, setOn] = useState(false)
  const [jobs, setJobs] = useState<Job[]>([])
  const [now, setNow] = useState(Date.now())
  const api = typeof window === 'undefined' ? undefined : (window.api as Partial<typeof window.api> | undefined)
  useEffect(() => {
    api?.shellGetSettings?.().then((s) => setOn(!!s?.shell), () => setOn(false))
  }, [api])
  useEffect(() => {
    if (!on || !api?.shellJobs) return
    let live = true
    const load = () => api.shellJobs!(chatId).then((j) => { if (live) { setJobs(Array.isArray(j) ? j : []); setNow(Date.now()) } }, () => {})
    load()
    const t = setInterval(load, POLL_MS)
    return () => { live = false; clearInterval(t) }
  }, [on, api, chatId])
  const stop = async (id: string): Promise<void> => {
    await api?.shellKillJob?.(chatId, id)
    setJobs(await api!.shellJobs!(chatId))
  }
  return (
    <>
      {jobs.length > 0 && (
        <div data-testid="shell-jobs" className="mt-3 flex flex-wrap items-center gap-2 rounded-[9px] bg-[#141414] px-2.5 py-2 text-xs" style={{ border: '0.5px solid rgba(255,255,255,0.09)' }}>
          <span className="text-content-muted">Background jobs in this chat</span>
          {jobs.map((j) => (
            <span key={j.id} data-testid="shell-job" className="inline-flex items-center gap-1.5 rounded-[7px] px-2 py-[3px] font-mono text-[11.5px] text-content-secondary" style={{ border: '0.5px solid rgba(255,255,255,0.09)' }}>
              <i className={`block w-[7px] h-[7px] rounded-full ${j.state === 'running' ? 'bg-emerald-500' : 'bg-white/20'}`} />
              <span className="max-w-[260px] truncate" title={j.command}>{j.id} {j.command}</span>
              <span className="text-content-muted">· {j.state === 'running' ? age(now - j.startedAt) : j.state}</span>
              {j.state === 'running' && <button className="underline underline-offset-2 hover:text-red-400" onClick={() => void stop(j.id)}>Stop</button>}
            </span>
          ))}
        </div>
      )}
      <FsRunChangesPanel runId="commands" live={false} chatId={chatId} />
    </>
  )
}
