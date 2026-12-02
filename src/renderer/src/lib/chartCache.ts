import { ByteLru } from './byteLru'

/**
 * Rendered matplotlib PNGs by code, as Blob object URLs in a byte-budgeted LRU (specs/chat-renderer-rebuild.md 5.5):
 * the image is decoded once into a Blob instead of living as a base64 string in the DOM and in a cache. An evicted
 * entry's URL is revoked. put() returns undefined when the image alone is over the budget (the caller then uses a
 * data: URL, as before).
 */
export function createBlobCache(maxBytes: number) {
  const lru = new ByteLru<string, { url: string; bytes: number }>(maxBytes, (v) => v.bytes, (v) => URL.revokeObjectURL(v.url))
  return {
    has: (key: string): boolean => lru.has(key),
    get: (key: string): string | undefined => lru.get(key)?.url,
    put(key: string, base64: string, type = 'image/png'): string | undefined {
      const bin = atob(base64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      const url = URL.createObjectURL(new Blob([bytes], { type }))
      if (lru.set(key, { url, bytes: bytes.length })) return url
      URL.revokeObjectURL(url)
      return undefined
    },
  }
}
