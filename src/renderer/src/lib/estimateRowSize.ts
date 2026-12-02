/**
 * Fallback row heights before a row is first measured (specs/chat-renderer-rebuild.md 5.2), and the bound on mounted
 * rows. Estimates only decide the spacer for rows never seen; a measured row uses its cached height.
 */
import type { Row } from './chatRows'

/** The smallest row a chat produces (a collapsed rail group: 2 px + a 13 px header + 6 px). */
export const MIN_ROW_HEIGHT = 21
/**
 * Mounted rows never exceed this: a 1600 px viewport with 1.5 viewports of overscan above and below is 6400 px, 305
 * rows of the smallest kind; the window trims overscan beyond the cap.
 */
export const MAX_MOUNTED_ROWS = 320

const LINE = 26 // 15 px text at line-height 1.75
const CHARS_PER_LINE = 95

function markdownHeight(content: string): number {
  if (/^(`{3,}|~{3,})\s*(matplotlib|mermaid|echarts|svg)\b/.test(content)) return 420
  const lines = content.split('\n')
  if (/^(`{3,}|~{3,})/.test(content)) return 60 + lines.length * 20
  let h = 0
  for (const l of lines) h += Math.max(1, Math.ceil(l.length / CHARS_PER_LINE)) * (l.startsWith('|') ? 41 : LINE)
  return h + 16
}

export function estimateRowSize(row: Row): number {
  switch (row.kind) {
    case 'user': return 96
    case 'divider': return 44
    case 'legacy': return 200
    case 'rail-group': return 36
    case 'rail-live': return 26
    case 'answer-block':
    case 'answer-tail': return row.gap + markdownHeight(row.content)
    case 'stock-chart': return row.gap + 392
    case 'notice': return row.gap + 24
    case 'stats': return row.gap + 28 + (row.stats ? 50 : 0) + (row.copyText ? 28 : 0)
  }
}
