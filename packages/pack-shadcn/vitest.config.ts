import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { SHADCN_SOURCES } from './src/sources.generated';

/** Where the sources seem to be, so their npm imports resolve from this package. */
const ROOT = fileURLToPath(new URL('./generated-project/', import.meta.url));

export default defineConfig({
  plugins: [
    {
      // Tests render the generated text itself: `@/x` is SHADCN_SOURCES['src/x.tsx'].
      name: 'shadcn-sources',
      enforce: 'pre',
      resolveId(id) {
        if (id.startsWith(ROOT)) return id;
        // Vite asks for a file under its root again by its path from there.
        if (id.startsWith('/generated-project/')) return ROOT + id.slice(19);
        if (!id.startsWith('@/')) return undefined;
        const path = `src/${id.slice(2)}`;
        return ROOT + (`${path}.tsx` in SHADCN_SOURCES ? `${path}.tsx` : `${path}.ts`);
      },
      load: (id) => (id.startsWith(ROOT) ? SHADCN_SOURCES[id.slice(ROOT.length)] : undefined),
    },
  ],
  test: { name: '@linkly/pack-shadcn' },
});
