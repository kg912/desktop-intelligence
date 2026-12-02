// specs/chat-renderer-rebuild.md 5.5, 5.6 (Phase 4): charts reserve their final box, so loading and ready have the
// same height; matplotlib images are Blob URLs from a byte-budgeted cache that revokes on eviction; ECharts shows an
// SVG poster (no live instance) until the reader interacts or it has been in view for a second; the stock chart's
// iframe mounts only near the viewport, in a box of the same size either way.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'

vi.mock('echarts-for-react', () => ({ default: () => <div data-testid="echarts-live" /> }))

import { MarkdownRow } from '../../renderer/src/components/chat/MarkdownRenderer'
import { StockChartBlock } from '../../renderer/src/components/chat/MessageBubble'
import { createBlobCache } from '../../renderer/src/lib/chartCache'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
let urls = 0
let observed: Array<{ cb: IntersectionObserverCallback; el?: Element; margin?: string }> = []
beforeEach(() => {
  urls = 0
  observed = []
  ;(URL as any).createObjectURL = vi.fn(() => `blob:test/${++urls}`)
  ;(URL as any).revokeObjectURL = vi.fn()
  ;(window as any).IntersectionObserver = class {
    entry: { cb: IntersectionObserverCallback; el?: Element; margin?: string }
    constructor(cb: IntersectionObserverCallback, o?: IntersectionObserverInit) { this.entry = { cb, margin: o?.rootMargin }; observed.push(this.entry) }
    observe(el: Element) { this.entry.el = el }
    unobserve() {} disconnect() {}
  }
  ;(window as any).api = {
    renderMatplotlib: vi.fn(async () => ({ success: true, imageBase64: PNG })),
    storePlot: vi.fn(async () => {}), obsGetPrefs: vi.fn(async () => ({ observabilityEnabled: false })),
    getZoomLevel: () => 0, setZoomLevel: () => {},
  }
})
afterEach(() => { cleanup(); vi.useRealTimers() })
const fence = (lang: string, body: string) => '```' + lang + '\n' + body + '\n```'
const see = (el: Element, on: boolean) => act(() => { for (const o of observed.filter((x) => x.el === el)) o.cb([{ isIntersecting: on, target: el } as IntersectionObserverEntry], {} as IntersectionObserver) })

describe('matplotlib', () => {
  it('loading and ready share the 16:9 box; ready is a Blob URL decoded async', async () => {
    const { container } = render(<MarkdownRow content={fence('matplotlib', 'plt.plot([1, 2])\n# loading-box')} first streaming={false} cursor={false} thought={null} />)
    const box = () => container.querySelector('[data-chart-box]') as HTMLElement
    expect(box().style.aspectRatio).toMatch(/^16 ?\/ ?9$/)
    expect(box().querySelector('.animate-spin')).toBeTruthy()
    await waitFor(() => expect(container.querySelector('img')).toBeTruthy(), { timeout: 2000 })
    expect(box().style.aspectRatio).toMatch(/^16 ?\/ ?9$/)
    const img = container.querySelector('img')!
    expect(img.getAttribute('src')).toMatch(/^blob:/)
    expect(img.getAttribute('decoding')).toBe('async')
  })

  it('the Blob cache revokes an evicted URL', () => {
    const cache = createBlobCache(100)
    const a = cache.put('a', 'x'.repeat(80))!
    cache.put('b', 'y'.repeat(80))
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(a)
    expect(cache.get('a')).toBeUndefined()
  })
})

describe('echarts', () => {
  const option = JSON.stringify({ xAxis: { type: 'category', data: ['a', 'b'] }, yAxis: { type: 'value' }, series: [{ type: 'bar', data: [1, 2] }] })

  it('a poster (SVG, no live instance) in the same box as loading; live mounts on interaction', async () => {
    const { container } = render(<MarkdownRow content={fence('echarts', option)} first streaming={false} cursor={false} thought={null} />)
    const box = () => container.querySelector('[data-chart-box]') as HTMLElement
    expect(box().style.height).toBe('260px')
    await waitFor(() => expect(screen.getByTestId('echarts-poster').innerHTML).toContain('<svg'), { timeout: 3000 })
    expect(box().style.height).toBe('260px')
    expect(screen.queryByTestId('echarts-live')).toBeNull()
    fireEvent.pointerEnter(box())
    expect(screen.getByTestId('echarts-live')).toBeTruthy()
  })

  it('live mounts after one second in view, not before', async () => {
    const { container } = render(<MarkdownRow content={fence('echarts', option.replace('"b"', '"c"'))} first streaming={false} cursor={false} thought={null} />)
    const box = container.querySelector('[data-chart-box]') as HTMLElement
    await waitFor(() => expect(screen.getByTestId('echarts-poster')).toBeTruthy(), { timeout: 3000 })
    vi.useFakeTimers()
    see(box, true)
    act(() => { vi.advanceTimersByTime(900) })
    expect(screen.queryByTestId('echarts-live')).toBeNull()
    act(() => { vi.advanceTimersByTime(200) })
    expect(screen.getByTestId('echarts-live')).toBeTruthy()
  })
})

describe('stock chart', () => {
  it('the iframe mounts within one viewport and unmounts beyond three; the 380 px box stays', () => {
    const { container } = render(<StockChartBlock symbol="ACME" fileUri="file:///work/charts/acme.html" phase="ready" />)
    const box = container.firstElementChild as HTMLElement
    expect(box.style.height).toBe('380px')
    expect(container.querySelector('iframe')).toBeNull()
    const near = observed.find((o) => o.el === box && o.margin?.startsWith('100%'))!
    const far = observed.find((o) => o.el === box && o.margin?.startsWith('300%'))!
    act(() => near.cb([{ isIntersecting: true, target: box } as IntersectionObserverEntry], {} as IntersectionObserver))
    expect(container.querySelector('iframe')).toBeTruthy()
    act(() => near.cb([{ isIntersecting: false, target: box } as IntersectionObserverEntry], {} as IntersectionObserver))
    expect(container.querySelector('iframe')).toBeTruthy()
    act(() => far.cb([{ isIntersecting: false, target: box } as IntersectionObserverEntry], {} as IntersectionObserver))
    expect(container.querySelector('iframe')).toBeNull()
    expect(box.style.height).toBe('380px')
  })
})
