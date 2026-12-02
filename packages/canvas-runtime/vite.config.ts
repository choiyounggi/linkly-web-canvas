import { defineConfig } from 'vite';

// The canvas runtime is served from its own port so the editor loads it
// cross-origin inside a sandboxed iframe (architecture: canvas-runtime).
export default defineConfig({
  server: {
    port: 5174,
    strictPort: true,
  },
});
