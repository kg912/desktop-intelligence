// Endpoint, base URL and authorization for each backend provider: one pure helper shared by ChatService.send and
// Scan with LLM (SKILL_SCREENER_SPEC §06), so the constants live in one place.

import type { BackendProvider } from '../../shared/types'

/** LM Studio OpenAI-compatible completions endpoint. Single source of truth. */
export const LMS_ENDPOINT = 'http://localhost:1234/v1/chat/completions'
/** LM Studio's native model list: key, format, loaded instances (specs/lms-load-controls.md 5, 6). */
export const LMS_MODELS_URL = 'http://localhost:1234/api/v1/models'
/** LM Studio SDK (websocket) address, same server. */
export const LMS_SDK_URL = 'ws://127.0.0.1:1234'
/** NVIDIA Build OpenAI-compatible completions endpoint. */
export const NVIDIA_ENDPOINT = 'https://integrate.api.nvidia.com/v1/chat/completions'
/** OpenRouter chat completions endpoint. */
export const OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions'
/**
 * MTPLX default base URL. The port is user-configurable in the MTPLX app, so the saved `mtplxBaseUrl` setting
 * always wins — this is only the fallback when nothing has been configured yet. Used as configured (a 127.0.0.1
 * rewrite was measured and rejected, progress row 304).
 */
export const MTPLX_DEFAULT_BASE_URL = 'http://localhost:8000'
export const OLLAMA_DEFAULT_BASE_URL = 'https://ollama.com'
/** End-of-sequence tokens that can leak into content. */
export const EOS_TOKENS_RE = /<\|(?:endoftext|im_end|eot_id|end)\|>/gi

export interface ProviderSettings {
  ollamaBaseUrl?: string
  mtplxBaseUrl?: string
  nvidiaApiKey?: string
  ollamaApiKey?: string
  openrouterApiKey?: string
}

/**
 * The MTPLX server origin+prefix without a trailing slash or `/v1`. The MTPLX app tells users to copy
 * "http://127.0.0.1:8000/v1", and every caller appends `/v1/...` itself, so a saved `/v1` made every request a 404.
 */
export function normalizeMtplxBaseUrl(url: string | undefined | null): string {
  return (url || MTPLX_DEFAULT_BASE_URL).trim().replace(/\/+$/, '').replace(/\/v1$/i, '') || MTPLX_DEFAULT_BASE_URL
}

/** The base URL the provider is reached at (what locality is computed from). */
export function providerBaseUrl(provider: BackendProvider, s: ProviderSettings): string {
  if (provider === 'nvidia') return new URL(NVIDIA_ENDPOINT).origin
  if (provider === 'openrouter') return new URL(OPENROUTER_ENDPOINT).origin
  if (provider === 'ollama') return (s.ollamaBaseUrl || OLLAMA_DEFAULT_BASE_URL).replace(/\/$/, '')
  if (provider === 'mtplx') return normalizeMtplxBaseUrl(s.mtplxBaseUrl)
  return new URL(LMS_ENDPOINT).origin
}

/** The chat endpoint: Ollama's native /api/chat, the OpenAI-compatible path for the rest. */
export function chatEndpoint(provider: BackendProvider, s: ProviderSettings): string {
  if (provider === 'nvidia') return NVIDIA_ENDPOINT
  if (provider === 'openrouter') return OPENROUTER_ENDPOINT
  if (provider === 'ollama') return `${providerBaseUrl('ollama', s)}/api/chat`
  if (provider === 'mtplx') return `${providerBaseUrl('mtplx', s)}/v1/chat/completions`
  return LMS_ENDPOINT
}

/**
 * Request headers. NVIDIA and OpenRouter need a key (throws when it is missing); Ollama sends one when set (local
 * instances need none); LM Studio and MTPLX are local servers with no auth.
 */
export function chatHeaders(provider: BackendProvider, s: ProviderSettings): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  if (provider === 'nvidia') {
    const k = s.nvidiaApiKey ?? ''
    if (!k) throw new Error('NVIDIA API key is not configured. Set it in Settings → Provider.')
    h['Authorization'] = `Bearer ${k}`
  } else if (provider === 'ollama') {
    if (s.ollamaApiKey) h['Authorization'] = `Bearer ${s.ollamaApiKey}`
  } else if (provider === 'openrouter') {
    const k = s.openrouterApiKey ?? ''
    if (!k) throw new Error('OpenRouter API key is not configured. Set it in Settings → Provider.')
    h['Authorization'] = `Bearer ${k}`
  }
  return h
}
