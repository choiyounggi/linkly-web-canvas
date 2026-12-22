import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { PACK_EXPORTS, SHARED_GLOBAL, SHARED_MODULES } from '@linkly/registry';
import { afterEach, describe, expect, it } from 'vitest';
import { BUNDLE_START_MARKER, ESBUILD_VERSION } from './constants';
import { manifest, scratchRoot, testAdapter } from './test-helpers';
import {
  buildScriptSource,
  cacheKey,
  entrySource,
  NPMRC_SOURCE,
  packageJsonSource,
  packCacheKey,
  sharedFilterSource,
  storageKey,
  writeWorkFiles,
} from './workdir';

const scratch = scratchRoot();
afterEach(() => scratch.cleanup());

describe('cache key', () => {
  it('is pack id @ pack version + adapter version, encoded as one path segment', () => {
    const adapter = testAdapter({ id: '@mui/material' });
    adapter.pack = { ...adapter.pack, id: '@mui/material', version: '7.3.4' };
    expect(cacheKey(adapter)).toBe('@mui/material@7.3.4+0.1.0');
    expect(packCacheKey('@mui/material', '7.3.4', '0.1.0')).toBe(cacheKey(adapter));
    expect(storageKey(cacheKey(adapter))).toBe('%40mui%2Fmaterial%407.3.4%2B0.1.0');
    expect(storageKey(cacheKey(adapter))).not.toContain('/');
  });
});

describe('entry.js', () => {
  it('imports every component, provider and theme factory and exports them by sorted key', () => {
    const adapter = testAdapter();
    adapter.pack = {
      ...adapter.pack,
      components: [
        { component: null, manifest: manifest({ name: 'Zeta', importPath: '@demo/ui' }) },
        {
          component: null,
          manifest: manifest({ name: 'Alpha', importPath: '@demo/ui', exportName: 'AlphaImpl' }),
        },
      ],
      providers: [{ importPath: '@demo/ui/styles', exportName: 'ThemeProvider' }],
      theme: { factory: { importPath: '@demo/ui/styles', exportName: 'createTheme' }, map: {} },
    };
    expect(entrySource(adapter)).toBe(
      [
        `import { AlphaImpl as _0 } from "@demo/ui";`,
        `import { Zeta as _1 } from "@demo/ui";`,
        `import { ThemeProvider as _2 } from "@demo/ui/styles";`,
        `import { createTheme as _3 } from "@demo/ui/styles";`,
        `export const ${PACK_EXPORTS} = {`,
        `  "@demo/ui#AlphaImpl": _0,`,
        `  "@demo/ui#Zeta": _1,`,
        `  "@demo/ui/styles#ThemeProvider": _2,`,
        `  "@demo/ui/styles#createTheme": _3,`,
        '};',
        '',
      ].join('\n'),
    );
  });

  it('uses the manifest name when exportName is absent and imports a shared export once', () => {
    const adapter = testAdapter();
    adapter.pack = {
      ...adapter.pack,
      components: [{ component: null, manifest: manifest({ name: 'Button' }) }],
      providers: [{ importPath: '@demo/ui', exportName: 'Button' }],
    };
    const source = entrySource(adapter);
    expect(source).toContain('import { Button as _0 } from "@demo/ui";');
    expect(source.match(/^import /gm)).toHaveLength(1);
  });

  it('quotes an export name that is not an identifier', () => {
    const adapter = testAdapter();
    adapter.pack = {
      ...adapter.pack,
      components: [{ component: null, manifest: manifest({ exportName: 'not-an-id' }) }],
    };
    expect(entrySource(adapter)).toContain('import { "not-an-id" as _0 } from "@demo/ui";');
  });
});

describe('package.json, .npmrc and build.mjs', () => {
  it('installs exactly the adapter packages plus one pinned esbuild', () => {
    const pkg = JSON.parse(packageJsonSource(testAdapter())) as Record<string, unknown>;
    expect(pkg['private']).toBe(true);
    expect(pkg['dependencies']).toEqual({ '@demo/ui': '1.2.3', esbuild: ESBUILD_VERSION });
    expect(ESBUILD_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('turns install scripts, audit and funding off', () => {
    expect(NPMRC_SOURCE.split('\n')).toEqual([
      'ignore-scripts=true',
      'audit=false',
      'fund=false',
      '',
    ]);
  });

  it('writes the shared module list and global from bundle.ts into build.mjs', () => {
    const script = buildScriptSource(testAdapter());
    expect(script).toContain(`const SHARED_GLOBAL = ${JSON.stringify(SHARED_GLOBAL)};`);
    expect(script).toContain(`const SHARED_MODULES = ${JSON.stringify(SHARED_MODULES)};`);
    expect(script).toContain(`console.log(${JSON.stringify(BUNDLE_START_MARKER)});`);
    expect(script).toContain("entryNames: 'pack'");
    expect(script).toContain('metafile: true');
    expect(script).toContain('const HAS_SOURCE = false;');
  });

  it('compiles the Tailwind entry after esbuild only when the adapter has one', () => {
    const plain = buildScriptSource(testAdapter());
    expect(plain).not.toContain('tailwind');
    // The entry is written as JSON: a quote in it stays inside the string.
    const script = buildScriptSource(testAdapter({ tailwind: { entry: "src/it's.css" } }));
    expect(script.startsWith(plain)).toBe(true);
    const step = script.slice(plain.length);
    expect(step).toContain(`'--input', "src/it's.css"`);
    expect(step.indexOf('execFileSync(')).toBeLessThan(step.indexOf('"dist/pack.css"'));
  });

  it('matches every shared module and nothing that only starts like one', () => {
    const filter = new RegExp(sharedFilterSource());
    for (const specifier of SHARED_MODULES) expect(filter.test(specifier)).toBe(true);
    expect(filter.test('react-dom/server')).toBe(false);
    expect(filter.test('react-is')).toBe(false);
    expect(filter.test('')).toBe(false);
  });
});

describe('writeWorkFiles', () => {
  it('writes the four build files and the src/ source files, skipping root files', async () => {
    const dir = await scratch.make();
    const adapter = testAdapter();
    adapter.pack = {
      ...adapter.pack,
      source: {
        files: {
          'src/components/Card.tsx': 'export const Card = () => null;\n',
          'components.json': '{}\n',
        },
      },
    };
    await writeWorkFiles(dir, adapter);
    expect((await readdir(dir)).sort()).toEqual([
      '.npmrc',
      'build.mjs',
      'entry.js',
      'package.json',
      'src',
    ]);
    expect(await readFile(path.join(dir, 'src/components/Card.tsx'), 'utf8')).toBe(
      'export const Card = () => null;\n',
    );
    expect(await readFile(path.join(dir, 'build.mjs'), 'utf8')).toContain(
      'const HAS_SOURCE = true;',
    );
  });

  it('refuses a source path that leaves src/', async () => {
    const dir = await scratch.make();
    const adapter = testAdapter();
    adapter.pack = { ...adapter.pack, source: { files: { 'src/../../escape.ts': 'x' } } };
    await expect(writeWorkFiles(dir, adapter)).rejects.toThrow('leaves src/');
  });
});
