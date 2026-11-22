import { describe, it, expect } from 'vitest'
import { chatEndpoint, normalizeMtplxBaseUrl } from '../providerEndpoint'

// Seen 2026-11-23: the MTPLX app says "connect your client to http://127.0.0.1:8000/v1"; saved as-is, every request
// went to /v1/v1/... and the server answered 404 while it was up and serving.
describe('normalizeMtplxBaseUrl', () => {
  it.each([
    ['http://localhost:8000/v1', 'http://localhost:8000'],
    ['http://localhost:8000/v1/', 'http://localhost:8000'],
    [' http://127.0.0.1:8000// ', 'http://127.0.0.1:8000'],
    ['http://localhost:8000', 'http://localhost:8000'],
    ['', 'http://localhost:8000'],
    [undefined, 'http://localhost:8000'],
  ])('%j → %s', (input, out) => expect(normalizeMtplxBaseUrl(input)).toBe(out))

  it('the chat endpoint never doubles /v1', () => {
    expect(chatEndpoint('mtplx', { mtplxBaseUrl: 'http://localhost:8000/v1' })).toBe('http://localhost:8000/v1/chat/completions')
  })
})
