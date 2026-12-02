/**
 * LRU map budgeted in bytes (specs/chat-renderer-rebuild.md 5.5): set() evicts the least recently used entries until
 * the total fits; get() promotes, has() does not; an entry larger than the whole budget is rejected. onEvict runs for
 * every value that leaves (eviction, overwrite, delete, clear), e.g. to revoke an object URL.
 */
export const stringBytes = (s: string): number => s.length * 2

export class ByteLru<K, V> {
  private map = new Map<K, { value: V; bytes: number }>()
  bytes = 0

  constructor(private readonly maxBytes: number, private readonly sizeOf: (v: V) => number, private readonly onEvict?: (v: V, k: K) => void) {}

  get size(): number { return this.map.size }
  has(key: K): boolean { return this.map.has(key) }

  get(key: K): V | undefined {
    const e = this.map.get(key)
    if (!e) return undefined
    this.map.delete(key)
    this.map.set(key, e)
    return e.value
  }

  /** false when the value alone is over the budget (nothing is stored or evicted). */
  set(key: K, value: V): boolean {
    const bytes = this.sizeOf(value)
    if (bytes > this.maxBytes) return false
    this.delete(key)
    this.map.set(key, { value, bytes })
    this.bytes += bytes
    while (this.bytes > this.maxBytes) this.delete(this.map.keys().next().value as K)
    return true
  }

  delete(key: K): boolean {
    const e = this.map.get(key)
    if (!e) return false
    this.map.delete(key)
    this.bytes -= e.bytes
    this.onEvict?.(e.value, key)
    return true
  }

  clear(): void { for (const k of [...this.map.keys()]) this.delete(k) }
}
