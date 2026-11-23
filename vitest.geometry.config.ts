import { defineConfig } from 'vitest/config'

// Real-layout geometry tests (src/tests/geometry): Electron + the preview Vite server. Separate from `npm test` so the
// unit suite stays fast; run with `npm run test:geometry`.
export default defineConfig({
  test: {
    include: ['src/tests/geometry/**/*.geometry.test.ts'],
    environment: 'node',
    reporter: 'verbose',
    fileParallelism: false,
  },
})
