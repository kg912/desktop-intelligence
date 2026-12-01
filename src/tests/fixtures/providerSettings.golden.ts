/**
 * Golden fixture of saved provider settings (specs/provider-settings.md section 4.6).
 *
 * Values come from the live app (2026-12-01). Personal values are placeholders: the API keys are fake, and the
 * system prompt is a placeholder of the same length (1398 characters) as the real one. Every value here must load,
 * display and reach the request exactly as stored, at every unit of the provider-settings work.
 */

/** 1398 characters, with newlines and leading spaces, so trimming or re-wrapping shows up as a length change. */
export const GOLDEN_SYSTEM_PROMPT = (() => {
  const head = '### USER CONTEXT\n1. **PROFILE**:\n  - Name: [your name] | Location: [city]\n  - Profession: [your role]\n  - Hardware: [your machine]\n'
  const line = '  - Note: [placeholder line kept for length]\n'
  let s = head
  while (s.length + line.length <= 1398) s += line
  return s + 'x'.repeat(1398 - s.length)
})()

export const GOLDEN_OLLAMA_CLOUD_URL = 'https://ollama.com'
export const GOLDEN_OLLAMA_LOCAL_URL = 'http://localhost:11434'

/** Persisted app-settings.json shape (SettingsStore.AppSettings keys), LM Studio running. */
export const GOLDEN_SETTINGS = Object.freeze({
  backendProvider: 'lmstudio' as const,
  temperature: 0.7,
  topP: 0.95,
  repeatPenalty: 1.1,
  maxOutputTokens: 70144,
  unlimitedOutputTokens: true,
  systemPrompt: GOLDEN_SYSTEM_PROMPT,
  gpuOffload: true,
  ollamaBaseUrl: GOLDEN_OLLAMA_CLOUD_URL,
  ollamaApiKey: 'ollama-placeholder-key',
  ollamaModel: 'gemma4:31b',
  mtplxBaseUrl: 'http://localhost:8000',
  openrouterApiKey: 'sk-or-placeholder-key',
  openrouterModel: 'deepseek/deepseek-v4.1-flash-1017',
  openrouterReasoningEffort: 'auto',
})

/** The LM Studio model config the Model panel reads (ModelConfig shape): context 262144 shows preset 256K. */
export const GOLDEN_MODEL_CONFIG = Object.freeze({
  modelId: 'qwen3.6-35b-a3b',
  contextLength: 262144,
  temperature: 0.7,
  topP: 0.95,
  repeatPenalty: 1.1,
  maxOutputTokens: 70144,
  unlimitedOutputTokens: true,
  systemPrompt: GOLDEN_SYSTEM_PROMPT,
  gpuOffload: true,
})
