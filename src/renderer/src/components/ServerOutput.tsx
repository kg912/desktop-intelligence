import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Terminal } from 'lucide-react'

/**
 * What the local server printed when the app started it: the command line, then its recent output. On the offline
 * screen this is usually the answer ("error: model is not available locally / try: mtplx pull …").
 */
export function ServerOutput({ command, log }: { command?: string | null; log?: string[] }) {
  const lines = log ?? []
  // LM Studio's log already carries its own "$ lms …" lines, one per command.
  const text = [...(command && !lines.some((l) => l.startsWith('$ ')) ? [`$ ${command}`] : []), ...lines].join('\n')
  const pre = useRef<HTMLPreElement>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight
  }, [text])

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* clipboard unavailable */ }
  }

  return (
    <div className="flex flex-col min-w-0 h-full rounded-lg border border-surface-border bg-[#121212]">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-surface-border">
        <Terminal className="w-3.5 h-3.5 text-content-tertiary" />
        <p className="text-[11px] font-medium uppercase tracking-wider text-content-tertiary">Server output</p>
        <button
          onClick={() => void copy()}
          disabled={!text}
          aria-label="Copy server output"
          className="ml-auto p-1 rounded text-content-tertiary hover:text-accent-400 disabled:opacity-30 transition-colors"
        >
          {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
        </button>
      </div>
      <pre
        ref={pre}
        aria-label="Server output"
        className="flex-1 min-h-[12rem] max-h-[26rem] overflow-auto px-3 py-2.5 text-[11px] leading-relaxed font-mono text-content-secondary whitespace-pre"
      >
        {text
          ? text.split('\n').map((l, i) => (
              <div
                key={i}
                className={
                  /^\s*error\b/i.test(l) ? 'text-accent-400'
                    : l.startsWith('$ ') ? 'text-content-primary'
                    : /^\s*try:/i.test(l) ? 'text-content-primary'
                    : undefined
                }
              >
                {l}
              </div>
            ))
          : <span className="text-content-muted">No output yet.</span>}
      </pre>
    </div>
  )
}
