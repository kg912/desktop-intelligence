// specs/lms-load-controls.md sections 4, 5, 6, 8: load config, sanitiser, readiness.
import { describe, it, expect } from 'vitest'
import { buildLoadConfig, loadConfigMatches, sanitizeLmsLoadSettings, sanitizeModelLoadSettings, selectedIsLoaded, findModel, type LmsApiModel } from '../lmsLoad'

describe('buildLoadConfig: the exact config object', () => {
  it('GGUF, every control at LM Studio default: context only (GPU offload on adds gpu max)', () => {
    expect(buildLoadConfig({ contextLength: 262144, gpuOffload: false, format: 'gguf', settings: {} })).toEqual({ contextLength: 262144 })
    expect(buildLoadConfig({ contextLength: 262144, gpuOffload: true, format: 'gguf', settings: {} })).toEqual({ contextLength: 262144, gpu: { ratio: 'max' } })
  })

  it('GGUF with every control set', () => {
    expect(buildLoadConfig({ contextLength: 8192, gpuOffload: true, format: 'gguf', settings: { keepInMemory: false, mmap: true, lazyMode: 'on', ttlSeconds: 900, warmUp: false } }))
      .toEqual({ contextLength: 8192, gpu: { ratio: 'max' }, keepModelInMemory: false, tryMmap: true, lazyMode: 'on' })
  })

  it('MLX with stale llama.cpp fields saved: none of them is sent', () => {
    expect(buildLoadConfig({ contextLength: 32768, gpuOffload: false, format: 'mlx', settings: { keepInMemory: false, mmap: false, lazyMode: 'off' } }))
      .toEqual({ contextLength: 32768 })
  })
})

describe('loadConfigMatches', () => {
  const loaded = { config: { contextLength: 262144, gpu: { ratio: 'max', splitStrategy: 'evenly' }, keepModelInMemory: false, tryMmap: true, lazyMode: 'auto' }, ttlSeconds: null }
  it('matches on the fields sent only', () => {
    expect(loadConfigMatches({ contextLength: 262144 }, undefined, loaded)).toBe(true)
    expect(loadConfigMatches({ contextLength: 262144, gpu: { ratio: 'max' }, keepModelInMemory: false }, undefined, loaded)).toBe(true)
  })
  it('differs on context, a set field, gpu or ttl', () => {
    expect(loadConfigMatches({ contextLength: 8192 }, undefined, loaded)).toBe(false)
    expect(loadConfigMatches({ contextLength: 262144, keepModelInMemory: true }, undefined, loaded)).toBe(false)
    expect(loadConfigMatches({ contextLength: 262144, gpu: { ratio: 'max' } }, undefined, { ...loaded, config: { ...loaded.config, gpu: { ratio: 0.5 } } })).toBe(false)
    expect(loadConfigMatches({ contextLength: 262144 }, 900, loaded)).toBe(false)
  })
})

describe('sanitizer (trust boundary)', () => {
  it('keeps the right types only', () => {
    expect(sanitizeModelLoadSettings({ keepInMemory: 'no', mmap: 1, lazyMode: 'auto', ttlSeconds: -5, warmUp: 'yes', extra: 1 })).toEqual({})
    expect(sanitizeModelLoadSettings({ keepInMemory: false, mmap: true, lazyMode: 'off', ttlSeconds: 900, warmUp: false }))
      .toEqual({ keepInMemory: false, mmap: true, lazyMode: 'off', ttlSeconds: 900, warmUp: false })
    expect(sanitizeModelLoadSettings({ ttlSeconds: 1.5 })).toEqual({})
    expect(sanitizeModelLoadSettings({ ttlSeconds: 10 ** 9 })).toEqual({})
  })
  it('the map: per-model isolation, junk dropped', () => {
    expect(sanitizeLmsLoadSettings(null)).toEqual({})
    expect(sanitizeLmsLoadSettings([1, 2])).toEqual({})
    expect(sanitizeLmsLoadSettings({ 'a/b': { keepInMemory: false }, 'c/d': { mmap: true }, ' ': { mmap: true }, 'e/f': { nope: 1 } }))
      .toEqual({ 'a/b': { keepInMemory: false }, 'c/d': { mmap: true } })
  })
})

describe('readiness: the selected model has a loaded instance', () => {
  const m = (key: string, loaded: boolean): LmsApiModel => ({ key, format: 'gguf', loaded_instances: loaded ? [{ id: key }] : [] })
  it('selected loaded', () => expect(selectedIsLoaded([m('a', false), m('sel', true)], 'sel')).toBe(true))
  it('only another model loaded', () => expect(selectedIsLoaded([m('other', true), m('sel', false)], 'sel')).toBe(false))
  it('none loaded', () => expect(selectedIsLoaded([m('sel', false)], 'sel')).toBe(false))
  it('no selection, or the selection is not installed', () => {
    expect(selectedIsLoaded([m('other', true)], undefined)).toBe(false)
    expect(selectedIsLoaded([m('other', true)], 'gone')).toBe(false)
  })
  it('the model info is the selected one, never models[0]', () => expect(findModel([m('first', true), m('sel', true)], 'sel')?.key).toBe('sel'))
})
