// The files a build's work folder holds before the container starts. Every
// value that crosses into the container comes from @linkly/registry here, on
// the host, and is written into the files as JSON.

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  exportKey,
  PACK_EXPORTS,
  PACK_FILES,
  SHARED_GLOBAL,
  SHARED_MODULES,
  type PackAdapter,
} from '@linkly/registry';
import { BUNDLE_START_MARKER, ESBUILD_VERSION } from './constants';

/** A build's cache key: `<pack id>@<pack version>+<adapter version>`. */
export const packCacheKey = (id: string, version: string, adapterVersion: string): string =>
  `${id}@${version}+${adapterVersion}`;

/** The cache key of an adapter's build. */
export const cacheKey = (adapter: PackAdapter): string =>
  packCacheKey(adapter.pack.id, adapter.pack.version, adapter.adapterVersion);

/** A cache key made safe as one path segment (folder name, storage key). */
export const storageKey = (key: string): string => encodeURIComponent(key);

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** One import of the pack: `exportKey` → where it comes from. */
function packImports(adapter: PackAdapter): Map<string, { importPath: string; name: string }> {
  const imports = new Map<string, { importPath: string; name: string }>();
  const add = (importPath: string, name: string) =>
    imports.set(exportKey(importPath, name), { importPath, name });
  for (const { manifest } of adapter.pack.components) {
    add(manifest.importPath, manifest.exportName ?? manifest.name);
  }
  for (const provider of adapter.pack.providers ?? []) {
    add(provider.importPath, provider.exportName);
  }
  const factory = adapter.pack.theme?.factory;
  if (factory !== undefined) add(factory.importPath, factory.exportName);
  return imports;
}

/**
 * `entry.js`: imports every component, provider and theme factory and exports
 * them as `linklyExports`, keys sorted.
 */
export function entrySource(adapter: PackAdapter): string {
  const keys = [...packImports(adapter).entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  const lines = keys.map(([, { importPath, name }], i) => {
    const imported = IDENTIFIER.test(name) ? name : JSON.stringify(name);
    return `import { ${imported} as _${i} } from ${JSON.stringify(importPath)};`;
  });
  const entries = keys.map(([key], i) => `  ${JSON.stringify(key)}: _${i},`);
  return [...lines, `export const ${PACK_EXPORTS} = {`, ...entries, '};', ''].join('\n');
}

/** `package.json`: the adapter's packages and esbuild, nothing else. */
export function packageJsonSource(adapter: PackAdapter): string {
  const pkg = {
    name: 'linkly-pack-build',
    private: true,
    dependencies: { ...adapter.install, esbuild: ESBUILD_VERSION },
  };
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

/** `.npmrc`: no install scripts, no audit or funding calls. */
export const NPMRC_SOURCE = 'ignore-scripts=true\naudit=false\nfund=false\n';

/** A regular expression source matching exactly the shared module specifiers. */
export function sharedFilterSource(): string {
  const escaped = SHARED_MODULES.map((s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
  return `^(${escaped.join('|')})$`;
}

/**
 * `build.mjs`: the esbuild run. Shared modules become reads of the shared
 * global; `@/` resolves into `./src/` when the pack has source files. An
 * adapter with `tailwind` gets a Tailwind compile after it.
 */
export function buildScriptSource(adapter: PackAdapter): string {
  const hasSource = adapter.pack.source !== undefined;
  return `import * as esbuild from 'esbuild';
import { writeFile } from 'node:fs/promises';

console.log(${JSON.stringify(BUNDLE_START_MARKER)});

const SHARED_GLOBAL = ${JSON.stringify(SHARED_GLOBAL)};
const SHARED_MODULES = ${JSON.stringify(SHARED_MODULES)};
const SHARED_FILTER = new RegExp(${JSON.stringify(sharedFilterSource())});
const HAS_SOURCE = ${JSON.stringify(hasSource)};

const sharedModules = {
  name: 'linkly-shared-modules',
  setup(build) {
    build.onResolve({ filter: SHARED_FILTER }, (args) =>
      SHARED_MODULES.includes(args.path)
        ? { path: args.path, namespace: 'linkly-shared' }
        : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: 'linkly-shared' }, (args) => ({
      contents:
        'module.exports = globalThis[' +
        JSON.stringify(SHARED_GLOBAL) +
        '][' +
        JSON.stringify(args.path) +
        '];',
      loader: 'js',
    }));
  },
};

const sourceAlias = {
  name: 'linkly-source-alias',
  setup(build) {
    build.onResolve({ filter: /^@\\// }, async (args) => {
      const result = await build.resolve('./src/' + args.path.slice(2), {
        kind: args.kind,
        resolveDir: process.cwd(),
      });
      return result.errors.length > 0 ? { errors: result.errors } : { path: result.path };
    });
  },
};

const result = await esbuild.build({
  entryPoints: ['entry.js'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  metafile: true,
  outdir: 'dist',
  entryNames: 'pack',
  jsx: 'automatic',
  loader: { '.css': 'css' },
  logLevel: 'info',
  plugins: HAS_SOURCE ? [sharedModules, sourceAlias] : [sharedModules],
});
await writeFile('dist/meta.json', JSON.stringify(result.metafile));
${adapter.tailwind === undefined ? '' : tailwindStepSource(adapter.tailwind.entry)}`;
}

/**
 * The end of `build.mjs` for an adapter with `tailwind`: compiles `entry` and
 * adds the result to `dist/pack.css`, after any CSS esbuild wrote there. A
 * failed compile throws, so the build fails with Tailwind's output in its log.
 */
const tailwindStepSource = (entry: string): string => `
const { execFileSync } = await import('node:child_process');
const { appendFile, readFile } = await import('node:fs/promises');
execFileSync(
  'node_modules/.bin/tailwindcss',
  ['--input', ${JSON.stringify(entry)}, '--output', 'dist/tailwind.css', '--minify'],
  { stdio: 'inherit' },
);
await appendFile(${JSON.stringify(`dist/${PACK_FILES.css}`)}, await readFile('dist/tailwind.css'));
`;

/**
 * Writes `package.json`, `entry.js`, `build.mjs`, `.npmrc` and the pack's
 * `src/**` source files into `dir`. Source paths that leave `dir/src` are refused.
 */
export async function writeWorkFiles(dir: string, adapter: PackAdapter): Promise<void> {
  await writeFile(path.join(dir, 'package.json'), packageJsonSource(adapter));
  await writeFile(path.join(dir, 'entry.js'), entrySource(adapter));
  await writeFile(path.join(dir, 'build.mjs'), buildScriptSource(adapter));
  await writeFile(path.join(dir, '.npmrc'), NPMRC_SOURCE);
  const srcRoot = path.join(dir, 'src');
  for (const [file, text] of Object.entries(adapter.pack.source?.files ?? {})) {
    if (!file.startsWith('src/')) continue;
    const target = path.resolve(dir, file);
    if (!target.startsWith(srcRoot + path.sep)) {
      throw new Error(`pack source path ${JSON.stringify(file)} leaves src/`);
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text);
  }
}
