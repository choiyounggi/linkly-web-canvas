import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // The code generator Worker (src/codeview/codegen.worker.ts) is a module worker.
  worker: { format: 'es' },
  // The dev dependency scan starts at index.html and does not follow `new Worker(...)`;
  // without the worker as an entry, its first load finds typescript and prettier,
  // re-optimizes and reloads the page (losing unsaved state).
  optimizeDeps: { entries: ['index.html', 'src/codeview/codegen.worker.ts'] },
  server: {
    port: 5173,
    strictPort: true,
    // The editor calls /api/projects…; the server (apps/server) serves /projects….
    // LINKLY_API_TARGET points it elsewhere (the e2e tests use port 3100).
    proxy: {
      '/api': {
        target: process.env['LINKLY_API_TARGET'] ?? 'http://localhost:3000',
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
  test: {
    name: '@linkly/editor',
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'jsdom',
    setupFiles: ['src/test/setup.ts'],
  },
});
