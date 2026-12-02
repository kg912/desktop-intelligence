// specs/chat-renderer-rebuild.md 5.5: the renderer caches are budgeted in bytes, not entries.
import { describe, it, expect, vi } from 'vitest'
import { ByteLru, stringBytes } from '../byteLru'

describe('ByteLru', () => {
  it('evicts least recently used entries until the total fits the byte budget', () => {
    const c = new ByteLru<string, string>(10, stringBytes)
    c.set('a', 'xx')   // 4 bytes (UTF-16)
    c.set('b', 'yy')   // 8
    c.set('c', 'zz')   // 12 → evicts a
    expect([c.has('a'), c.has('b'), c.has('c')]).toEqual([false, true, true])
    expect(c.bytes).toBe(8)
  })

  it('get promotes, has does not', () => {
    const c = new ByteLru<string, string>(8, stringBytes)
    c.set('a', 'xx'); c.set('b', 'yy')
    expect(c.has('a')).toBe(true)        // no promotion: a stays oldest
    c.set('c', 'zz')
    expect(c.has('a')).toBe(false)
    c.get('b')                           // promote b over c
    c.set('d', 'ww')
    expect([c.has('b'), c.has('c'), c.has('d')]).toEqual([true, false, true])
  })

  it('rejects an entry larger than the whole budget and keeps the rest', () => {
    const c = new ByteLru<string, string>(8, stringBytes)
    c.set('a', 'xx')
    expect(c.set('big', 'xxxxx')).toBe(false)
    expect([c.has('big'), c.has('a'), c.bytes]).toEqual([false, true, 4])
  })

  it('overwriting replaces the size and calls onEvict for the old value and every eviction', () => {
    const onEvict = vi.fn()
    const c = new ByteLru<string, string>(8, stringBytes, onEvict)
    c.set('a', 'xx'); c.set('a', 'xyz')
    expect(c.bytes).toBe(6)
    expect(onEvict).toHaveBeenCalledWith('xx', 'a')
    c.set('b', 'yy')
    expect(onEvict).toHaveBeenCalledWith('xyz', 'a')
    c.clear()
    expect(onEvict).toHaveBeenCalledWith('yy', 'b')
    expect(c.bytes).toBe(0)
  })
})
