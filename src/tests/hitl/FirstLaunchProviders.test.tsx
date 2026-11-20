// The setup flow offers only the selectable providers (DISABLED_PROVIDERS hides NVIDIA Build).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, waitFor } from '@testing-library/react'
import { FirstLaunchModal } from '../../renderer/src/components/settings/FirstLaunchModal'

afterEach(() => cleanup())

describe('first launch provider choice', () => {
  it('lists LM Studio, Ollama and OpenRouter, and never NVIDIA', async () => {
    ;(window as any).api = {
      getBackendSettings: vi.fn(async () => ({ provider: 'lmstudio' })),
      getAvailableModels: vi.fn(async () => []),
      getDaemonState: vi.fn(async () => ({ phase: 'idle', error: null, stderr: null })),
      onDaemonStateChange: vi.fn(() => () => {}),
      saveBackendSettings: vi.fn(async () => {}),
      getOllamaModels: vi.fn(async () => ({ models: [], error: null })),
      initializeApp: vi.fn(async () => ({ success: true })),
    }
    render(<FirstLaunchModal onComplete={() => {}} />)
    await waitFor(() => expect(document.body.textContent).toContain('AI Provider'))
    const grid = [...document.querySelectorAll('p')].find((p) => p.textContent === 'AI Provider')!.nextElementSibling!
    expect([...grid.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['LM Studio', 'Ollama', 'OpenRouter'])
    expect(document.body.textContent).not.toMatch(/nvidia/i)
  })
})
