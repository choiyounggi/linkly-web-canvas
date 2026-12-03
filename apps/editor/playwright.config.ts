import { defineConfig, devices } from '@playwright/test';

const port = 5173;

export default defineConfig({
  testDir: './e2e',
  forbidOnly: Boolean(process.env['CI']),
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${port}`,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // apps/server with its in-memory store (no DATABASE_URL); vite proxies /api to it.
      command: 'pnpm --filter @linkly/server start',
      url: 'http://localhost:3000/health',
      env: { PORT: '3000', DATABASE_URL: '' },
      reuseExistingServer: !process.env['CI'],
      timeout: 60_000,
    },
    {
      command: 'pnpm exec vite --port 5173 --strictPort',
      url: `http://localhost:${port}`,
      reuseExistingServer: !process.env['CI'],
      timeout: 60_000,
    },
  ],
});
