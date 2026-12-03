import react from '@vitejs/plugin-react';
import { defaultAllowedOrigins } from 'vite';
import { defineConfig } from 'vitest/config';
import { editorOriginFrom, runtimeHeaders } from './src/headers';

// The only page allowed to embed the runtime (Content-Security-Policy frame-ancestors).
const headers = runtimeHeaders(editorOriginFrom(process.env['LINKLY_EDITOR_ORIGIN']));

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
    headers,
  },
  preview: { headers },
  test: {
    name: '@linkly/canvas-runtime',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
