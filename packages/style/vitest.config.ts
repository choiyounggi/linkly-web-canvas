import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@linkly/style',
    // e2e/*.spec.ts runs under Playwright (pnpm --filter @linkly/style test:e2e).
    include: ['src/**/*.test.ts'],
  },
});
