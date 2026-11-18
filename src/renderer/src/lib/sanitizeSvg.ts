/**
 * SVG hardening (SKILLS spec §10 "App-side hardening"): ```svg blocks were injected verbatim on the reasoning that
 * only the local model writes them; skills and fetched pages can now steer that model. The renderer CSP already blocks
 * inline handlers and remote fetches (index.html: script-src 'self', img-src 'self' data: blob:); this strip is the
 * second layer. Uses the browser's own lenient HTML parser (no dependency), so malformed model SVG still renders.
 */
const DROP = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed', 'audio', 'video', 'handler', 'listener'])
const SAFE_HREF = /^(#|data:image\/(png|jpe?g|gif|webp);)/i

export function sanitizeSvg(markup: string): string {
  const doc = new DOMParser().parseFromString(markup, 'text/html')
  const svg = doc.querySelector('svg')
  if (!svg) return ''
  const walk = (el: Element): void => {
    for (const child of [...el.children]) {
      if (DROP.has(child.tagName.toLowerCase())) { child.remove(); continue }
      walk(child)
    }
    for (const a of [...el.attributes]) {
      const name = a.name.toLowerCase()
      const v = a.value.trim()
      if (name.startsWith('on')) el.removeAttribute(a.name)
      else if ((name === 'href' || name === 'xlink:href' || name === 'src') && !SAFE_HREF.test(v)) el.removeAttribute(a.name)
      else if (/url\(\s*['"]?\s*(https?:|\/\/|javascript:)/i.test(v) || /javascript:/i.test(v)) el.removeAttribute(a.name)
    }
    if (el.tagName.toLowerCase() === 'style' && /@import|url\(\s*['"]?\s*(https?:|\/\/)/i.test(el.textContent ?? '')) el.textContent = ''
  }
  walk(svg)
  return svg.outerHTML
}
