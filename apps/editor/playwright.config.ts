import { defineConfig, devices } from '@playwright/test';

const port = 5173;
// Not 3000: another app on this machine may hold that port, and the editor's dev proxy
// would then talk to it. Both servers are always started fresh for the same reason.
const apiPort = 3100;
// The canvas runtime iframe (packages/canvas-runtime); the editor loads it from here.
const runtimePort = 5174;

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
      url: `http://localhost:${apiPort}/health`,
      env: { PORT: String(apiPort), DATABASE_URL: '' },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm exec vite --port ${port} --strictPort`,
      url: `http://localhost:${port}`,
      // A dev server started elsewhere would proxy /api to port 3000, not to apiPort.
      env: {
        LINKLY_API_TARGET: `http://localhost:${apiPort}`,
        VITE_CANVAS_RUNTIME_URL: `http://localhost:${runtimePort}/`,
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // Started fresh like the others: a stale runtime build would answer the editor.
      command: `pnpm --filter @linkly/canvas-runtime exec vite --port ${runtimePort} --strictPort`,
      url: `http://localhost:${runtimePort}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
