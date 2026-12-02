import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
    environment: 'node',
    // Machine timezone must never leak into the code under test.
    env: { TZ: 'Pacific/Chatham' },
    coverage: {
      include: ['src/shared/**'],
      thresholds: { lines: 90 },
    },
  },
});
