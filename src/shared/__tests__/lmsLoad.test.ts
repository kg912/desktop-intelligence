// specs/lms-load-controls.md sections 4, 5, 6, 8: load config, sanitiser, readiness.
import { describe, it, expect } from 'vitest'
import { buildLoadConfig, cacheTypeRatio, loadConfigMatches, sanitizeLmsLoadSettings, sanitizeModelLoadSettings, selectedIsLoaded, findModel, type LmsApiModel } from '../lmsLoad'

describe('buildLoadConfig: the exact config object', () => {
  it('GGUF, every control at LM Studio default: context only (GPU offload on adds gpu max)', () => {
    expect(buildLoadConfig({ contextLength: 262144, gpuOffload: false, format: 'gguf', settings: {} })).toEqual({ contextLength: 262144 })
    expect(buildLoadConfig({ contextLength: 262144, gpuOffload: true, format: 'gguf', settings: {} })).toEqual({ contextLength: 262144, gpu: { ratio: 'max' } })
  })

  it('GGUF with every control set', () => {
    expect(buildLoadConfig({ contextLength: 8192, gpuOffload: true, format: 'gguf', settings: { keepInMemory: false, mmap: true, lazyMode: 'on', ttlSeconds: 900, warmUp: false } }))
      .toEqual({ contextLength: 8192, gpu: { ratio: 'max' }, keepModelInMemory: false, tryMmap: true, lazyMode: 'on' })
  })

  // specs/lms-load-controls.md 5, "KV cache": the SDK's own fields, never a raw llama.cpp argument.
  it('GGUF cache types: sent as the SDK field names, and only when set', () => {
    expect(buildLoadConfig({ contextLength: 262144, gpuOffload: true, format: 'gguf', settings: { cacheTypeK: 'q8_0' } }))
      .toEqual({ contextLength: 262144, gpu: { ratio: 'max' }, llamaKCacheQuantizationType: 'q8_0' })
    expect(buildLoadConfig({ contextLength: 262144, gpuOffload: false, format: 'gguf', settings: { cacheTypeK: 'q8_0', cacheTypeV: 'q4_0', flashAttention: true } }))
      .toEqual({ contextLength: 262144, llamaKCacheQuantizationType: 'q8_0', llamaVCacheQuantizationType: 'q4_0', flashAttention: true })
  })

  it('MLX with stale llama.cpp fields saved: none of them is sent', () => {
    expect(buildLoadConfig({ contextLength: 32768, gpuOffload: false, format: 'mlx', settings: { keepInMemory: false, mmap: false, lazyMode: 'off', cacheTypeK: 'q8_0', cacheTypeV: 'q8_0', flashAttention: true } }))
      .toEqual({ contextLength: 32768 })
  })
})

describe('cacheTypeRatio: the saving a cache type makes, from ggml block sizes', () => {
  it('default and f16 are no saving', () => {
    expect(cacheTypeRatio(undefined)).toBe(1)
    expect(cacheTypeRatio('f16')).toBe(1)
  })
  it('q8_0 is a little over half, q4_0 a little over a quarter', () => {
    expect(cacheTypeRatio('q8_0')).toBeCloseTo(34 / 64, 5)
    expect(cacheTypeRatio('q4_0')).toBeCloseTo(18 / 64, 5)
    expect(cacheTypeRatio('f32')).toBe(2)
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
  it('cache types: only a type llama.cpp knows, every one of them accepted', () => {
    expect(sanitizeModelLoadSettings({ cacheTypeK: 'q8_0', cacheTypeV: 'iq4_nl' })).toEqual({ cacheTypeK: 'q8_0', cacheTypeV: 'iq4_nl' })
    expect(sanitizeModelLoadSettings({ cacheTypeK: 'f16', cacheTypeV: 'f32' })).toEqual({ cacheTypeK: 'f16', cacheTypeV: 'f32' })
    expect(sanitizeModelLoadSettings({ cacheTypeK: 'q3_k', cacheTypeV: 8 })).toEqual({})
    expect(sanitizeModelLoadSettings({ cacheTypeK: null })).toEqual({})
  })
  it('flash attention: a boolean only', () => {
    expect(sanitizeModelLoadSettings({ flashAttention: true })).toEqual({ flashAttention: true })
    expect(sanitizeModelLoadSettings({ flashAttention: false })).toEqual({ flashAttention: false })
    expect(sanitizeModelLoadSettings({ flashAttention: 'on' })).toEqual({})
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
