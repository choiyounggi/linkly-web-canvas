import react from '@vitejs/plugin-react';
import { defaultAllowedOrigins } from 'vite';
import { defineConfig } from 'vitest/config';

// The canvas runtime is served from its own port so the editor loads it
// cross-origin inside a sandboxed iframe (architecture: canvas-runtime).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    strictPort: true,
    // The iframe is sandboxed without allow-same-origin, so its module requests
    // come from origin 'null', which Vite's default (localhost only) refuses.
    // Allow that one origin on top of the default.
    cors: { origin: [defaultAllowedOrigins, 'null'] },
  },
  test: {
    name: '@linkly/canvas-runtime',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
