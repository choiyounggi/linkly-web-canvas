// codegen must run in a browser Web Worker (T2.5): bundle it with the repo's
// Vite for the browser and check no Node built-in is left as an import.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
// dist/: ESLint skips it (the lint gate reads gitignored files too).
const OUT = `${REPO}fixtures/out/codegen-bundle/dist`;

interface Vite {
  build(config: Record<string, unknown>): Promise<unknown>;
}

/** The Vite the editor builds with (the root has none of its own). */
async function loadVite(): Promise<Vite> {
  const require = createRequire(`${REPO}apps/editor/package.json`);
  return (await import(pathToFileURL(require.resolve('vite')).href)) as Vite;
}

/** `from 'fs'`, `import('node:path')`, `require("os")` and the like. */
const NODE_IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["'](?:node:[^"']+|fs|fs\/promises|path|os|crypto|module|url|util|buffer|stream|child_process|perf_hooks|inspector|worker_threads)["']/g;

describe('codegen browser bundle', () => {
  it('finds a Node built-in import (the check is not blind)', () => {
    const sample = [
      "import fs from 'fs';",
      'import { join } from "node:path";',
      "const os = require('os');",
      "await import('node:crypto');",
      "const text = 'from the fs docs';",
    ].join('\n');
    expect(sample.match(NODE_IMPORT)).toHaveLength(4);
    expect(''.match(NODE_IMPORT)).toBeNull();
  });

  it('builds for the browser with no Node built-in left as an import', async () => {
    const { build } = await loadVite();
    await build({
      configFile: false,
      logLevel: 'error',
      root: REPO,
      build: {
        target: 'esnext',
        outDir: OUT,
        emptyOutDir: true,
        lib: {
          entry: `${REPO}packages/codegen/src/index.ts`,
          formats: ['es'],
          fileName: 'codegen',
        },
      },
    });
    const files = readdirSync(OUT).filter((file) => file.endsWith('.js'));
    expect(files.length).toBeGreaterThan(0);
    let bytes = 0;
    for (const file of files) {
      bytes += statSync(`${OUT}/${file}`).size;
      expect(readFileSync(`${OUT}/${file}`, 'utf8').match(NODE_IMPORT), file).toBeNull();
    }
    console.log(`codegen browser bundle: ${files.join(', ')} ${bytes} bytes`);
  }, 180_000);
});
