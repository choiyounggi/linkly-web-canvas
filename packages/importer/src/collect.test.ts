import { randomUUID } from 'node:crypto';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Project, ts } from 'ts-morph';
import { afterEach, describe, expect, it } from 'vitest';
import { collectSources, SourceCollectError } from './collect';
import { discover } from './discover';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const ACME = path.join(repoRoot, 'fixtures/repos/vendor-acme');
// Scratch projects in the git-ignored .claude/tmp at the repo root, one folder per test process.
const TMP = path.join(
  repoRoot,
  '.claude/tmp/importer-collect-test',
  `${process.pid}-${randomUUID().slice(0, 8)}`,
);
const SOURCE = 'src/vendor/acme';
const BADGE = `${SOURCE}/src/components/StatusBadge.tsx`;

afterEach(async () => {
  await rm(TMP, { recursive: true, force: true });
});

/** A project root holding the vendor-acme fixture at src/vendor/acme. */
async function acmeProject(): Promise<string> {
  const root = path.join(TMP, `acme-${randomUUID().slice(0, 8)}`);
  await cp(ACME, path.join(root, SOURCE), { recursive: true });
  return root;
}

/** A project root whose src/vendor/acme holds `files` (source-relative path → text). */
async function scratchSource(files: Record<string, string>): Promise<string> {
  const root = path.join(TMP, `scratch-${randomUUID().slice(0, 8)}`);
  for (const [relative, text] of Object.entries(files)) {
    const full = path.join(root, SOURCE, relative);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, text);
  }
  return root;
}

const TSCONFIG = JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } });

/** The SourceCollectError `promise` rejects with. */
async function collectError(promise: Promise<unknown>): Promise<SourceCollectError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(SourceCollectError);
  return error as SourceCollectError;
}

describe('collectSources — vendor-acme', () => {
  it('collects the component, its @/types and its CSS module, and rewrites @/types', async () => {
    const root = await acmeProject();
    const result = await collectSources({
      root,
      sourceDir: SOURCE,
      entries: [BADGE],
      dependencies: { clsx: '^2.1.0', 'left-pad': '1.3.0' },
    });
    expect(Object.keys(result.files)).toEqual([
      `${SOURCE}/src/components/StatusBadge.module.css`,
      BADGE,
      `${SOURCE}/src/types.ts`,
    ]);
    expect(result.packages).toEqual({ clsx: '^2.1.0' });
    const badge = result.files[BADGE]!;
    expect(badge).toContain("import type { Status } from '../types';");
    expect(badge).not.toContain('@/types');
    expect(badge).toContain("import styles from './StatusBadge.module.css';");
    expect(result.files[`${SOURCE}/src/types.ts`]).toBe(
      "export type Status = 'ok' | 'warn' | 'error';\n",
    );
  });

  it('discover with the source tsconfig keeps the Status prop type (enum of three)', async () => {
    const root = await acmeProject();
    const result = await discover({
      root,
      include: [`${SOURCE}/**/*.tsx`],
      category: 'acme',
      tsconfig: `${SOURCE}/tsconfig.json`,
    });
    expect(result.components.map((c) => c.manifest.importPath)).toEqual([
      '@/vendor/acme/src/components/StatusBadge',
    ]);
    expect(result.components[0]?.manifest.props['status']).toEqual({
      type: 'enum',
      options: ['ok', 'warn', 'error'],
      default: 'ok',
    });
  });

  it('without the source tsconfig the same prop loses its type (why the option exists)', async () => {
    const root = await acmeProject();
    const result = await discover({ root, include: [`${SOURCE}/**/*.tsx`], category: 'acme' });
    expect(result.components[0]?.manifest.props['status']).toBeUndefined();
  });

  it('rejects a tsconfig path outside root (error)', async () => {
    const root = await acmeProject();
    await expect(discover({ root, tsconfig: '../tsconfig.json' })).rejects.toThrow(TypeError);
    await expect(
      collectSources({
        root,
        sourceDir: SOURCE,
        entries: [BADGE],
        dependencies: {},
        tsconfig: '/x',
      }),
    ).rejects.toThrow(TypeError);
  });
});

describe('collectSources — refusals', () => {
  it('not-found: a relative import with no file', async () => {
    const root = await scratchSource({
      'src/A.tsx': "import { B } from './B';\nexport const A = B;\n",
    });
    const error = await collectError(
      collectSources({
        root,
        sourceDir: SOURCE,
        entries: [`${SOURCE}/src/A.tsx`],
        dependencies: {},
      }),
    );
    expect(error).toMatchObject({
      code: 'UNSUPPORTED_SOURCE_FILE',
      file: `${SOURCE}/src/A.tsx`,
      specifier: './B',
      reason: 'not-found',
    });
  });

  it('outside-source: a relative import that leaves the source folder', async () => {
    const root = await scratchSource({
      'src/A.tsx': "import { X } from '../../../outside';\nexport const A = X;\n",
    });
    await writeFile(path.join(root, 'src/vendor/outside.ts'), 'export const X = 1;\n');
    const error = await collectError(
      collectSources({
        root,
        sourceDir: SOURCE,
        entries: [`${SOURCE}/src/A.tsx`],
        dependencies: {},
      }),
    );
    expect(error).toMatchObject({ specifier: '../../../outside', reason: 'outside-source' });
  });

  it('outside-source: an @/ path whose tsconfig target leaves the source folder', async () => {
    const root = await scratchSource({
      'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['../../*'] } } }),
      'src/A.tsx': "import { X } from '@/lib/x';\nexport const A = X;\n",
    });
    const error = await collectError(
      collectSources({
        root,
        sourceDir: SOURCE,
        entries: [`${SOURCE}/src/A.tsx`],
        dependencies: {},
      }),
    );
    expect(error).toMatchObject({ specifier: '@/lib/x', reason: 'outside-source' });
  });

  it('file-type: an imported .svg', async () => {
    const root = await scratchSource({
      'src/A.tsx': "import logo from './logo.svg';\nexport const A = logo;\n",
      'src/logo.svg': '<svg/>',
    });
    const error = await collectError(
      collectSources({
        root,
        sourceDir: SOURCE,
        entries: [`${SOURCE}/src/A.tsx`],
        dependencies: {},
      }),
    );
    expect(error).toMatchObject({ specifier: './logo.svg', reason: 'file-type' });
  });

  it('css-import: a .css file with @import', async () => {
    const root = await scratchSource({
      'src/A.tsx': "import './a.css';\nexport const A = 1;\n",
      'src/a.css': "@import './b.css';\n.a { color: red; }\n",
    });
    const error = await collectError(
      collectSources({
        root,
        sourceDir: SOURCE,
        entries: [`${SOURCE}/src/A.tsx`],
        dependencies: {},
      }),
    );
    expect(error).toMatchObject({ file: `${SOURCE}/src/a.css`, reason: 'css-import' });
  });

  it('UNKNOWN_DEPENDENCY: a package only in devDependencies (not passed) or absent', async () => {
    const root = await scratchSource({
      'src/A.tsx': "import x from '@scope/pkg/sub';\nexport const A = x;\n",
    });
    const error = await collectError(
      collectSources({
        root,
        sourceDir: SOURCE,
        entries: [`${SOURCE}/src/A.tsx`],
        dependencies: { '@scope/other': '1.0.0' },
      }),
    );
    expect(error).toMatchObject({
      code: 'UNKNOWN_DEPENDENCY',
      file: `${SOURCE}/src/A.tsx`,
      package: '@scope/pkg',
    });
    expect(error.reason).toBeUndefined();
  });

  it('treats another alias (~/) as a package', async () => {
    const root = await scratchSource({
      'src/A.tsx': "import x from '~/x';\nexport const A = x;\n",
    });
    const error = await collectError(
      collectSources({
        root,
        sourceDir: SOURCE,
        entries: [`${SOURCE}/src/A.tsx`],
        dependencies: {},
      }),
    );
    expect(error).toMatchObject({ code: 'UNKNOWN_DEPENDENCY', package: '~' });
  });

  it('empty-file and file-name: files a pack source cannot hold', async () => {
    const root = await scratchSource({
      'src/A.tsx': "import './empty';\nexport const A = 1;\n",
      'src/empty.ts': '',
      'src/B C.tsx': 'export const B = 1;\n',
    });
    const empty = await collectError(
      collectSources({
        root,
        sourceDir: SOURCE,
        entries: [`${SOURCE}/src/A.tsx`],
        dependencies: {},
      }),
    );
    expect(empty).toMatchObject({ file: `${SOURCE}/src/empty.ts`, reason: 'empty-file' });
    const name = await collectError(
      collectSources({
        root,
        sourceDir: SOURCE,
        entries: [`${SOURCE}/src/B C.tsx`],
        dependencies: {},
      }),
    );
    expect(name).toMatchObject({ reason: 'file-name' });
  });

  it('unsupported-specifier: an @/ import written with an escape', async () => {
    const root = await scratchSource({
      'tsconfig.json': TSCONFIG,
      'src/A.tsx': "import { X } from '\\x40/x';\nexport const A = X;\n",
      'src/x.ts': 'export const X = 1;\n',
    });
    const error = await collectError(
      collectSources({
        root,
        sourceDir: SOURCE,
        entries: [`${SOURCE}/src/A.tsx`],
        dependencies: {},
      }),
    );
    expect(error).toMatchObject({ specifier: '@/x', reason: 'unsupported-specifier' });
  });

  it('rejects a sourceDir outside root and a relative root (error)', async () => {
    await expect(
      collectSources({ root: TMP, sourceDir: '../x', entries: [], dependencies: {} }),
    ).rejects.toThrow(TypeError);
    await expect(
      collectSources({ root: 'relative', sourceDir: SOURCE, entries: [], dependencies: {} }),
    ).rejects.toThrow(TypeError);
  });
});

describe('collectSources — boundaries', () => {
  it('a file with no imports is collected alone, with no packages', async () => {
    const root = await scratchSource({ 'src/A.tsx': 'export const A = () => null;\n' });
    const result = await collectSources({
      root,
      sourceDir: SOURCE,
      entries: [`${SOURCE}/src/A.tsx`],
      dependencies: {},
    });
    expect(result).toEqual({
      files: { [`${SOURCE}/src/A.tsx`]: 'export const A = () => null;\n' },
      packages: {},
    });
  });

  it('no entries → nothing collected', async () => {
    const root = await scratchSource({ 'src/A.tsx': 'export const A = 1;\n' });
    expect(
      await collectSources({ root, sourceDir: SOURCE, entries: [], dependencies: {} }),
    ).toEqual({ files: {}, packages: {} });
  });

  it('a tsconfig without @/* resolves @/ to ./src/* of the source folder, through index files', async () => {
    const root = await scratchSource({
      'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true } }),
      'src/components/A.tsx':
        "import { u } from '@/lib';\nimport s from '@/a.css';\nexport const A = u + s;\n",
      'src/lib/index.ts': 'export const u = 1;\n',
      'src/a.css': '.a { color: red; }\n',
    });
    const result = await collectSources({
      root,
      sourceDir: SOURCE,
      entries: [`${SOURCE}/src/components/A.tsx`],
      dependencies: {},
    });
    expect(Object.keys(result.files)).toEqual([
      `${SOURCE}/src/a.css`,
      `${SOURCE}/src/components/A.tsx`,
      `${SOURCE}/src/lib/index.ts`,
    ]);
    expect(result.files[`${SOURCE}/src/components/A.tsx`]).toBe(
      "import { u } from '../lib/index';\nimport s from '../a.css';\nexport const A = u + s;\n",
    );
  });

  it('a cycle A ↔ B collects each once; shared modules (react, react/jsx-runtime) are not packages', async () => {
    const root = await scratchSource({
      'tsconfig.json': TSCONFIG,
      'src/A.tsx':
        "import { useState } from 'react';\nimport { B } from '@/B';\nexport const A = () => B(useState);\n",
      'src/B.tsx':
        "import 'react/jsx-runtime';\nexport { A } from './A';\nexport const B = (x: unknown) => x;\n",
    });
    const result = await collectSources({
      root,
      sourceDir: SOURCE,
      entries: [`${SOURCE}/src/A.tsx`, `${SOURCE}/src/B.tsx`],
      dependencies: {},
    });
    expect(Object.keys(result.files)).toEqual([`${SOURCE}/src/A.tsx`, `${SOURCE}/src/B.tsx`]);
    expect(result.files[`${SOURCE}/src/A.tsx`]).toContain("from './B';");
    expect(result.packages).toEqual({});
  });

  it("folder imports ('./', '../', '@/components/') collect the folder's index.tsx, rewritten so tsc resolves it", async () => {
    const root = await scratchSource({
      'tsconfig.json': TSCONFIG,
      'src/components/index.tsx': 'export const Button = 1;\n',
      'src/components/A.tsx': "import { Button } from './';\nexport const A = Button;\n",
      'src/components/inner/B.tsx': "import { Button } from '../';\nexport const B = Button;\n",
      'src/pages/C.tsx': "import { Button } from '@/components/';\nexport const C = Button;\n",
    });
    const result = await collectSources({
      root,
      sourceDir: SOURCE,
      entries: [
        `${SOURCE}/src/components/A.tsx`,
        `${SOURCE}/src/components/inner/B.tsx`,
        `${SOURCE}/src/pages/C.tsx`,
      ],
      dependencies: {},
    });
    expect(Object.keys(result.files)).toEqual([
      `${SOURCE}/src/components/A.tsx`,
      `${SOURCE}/src/components/index.tsx`,
      `${SOURCE}/src/components/inner/B.tsx`,
      `${SOURCE}/src/pages/C.tsx`,
    ]);
    expect(result.files[`${SOURCE}/src/pages/C.tsx`]).toContain("from '../components/index';");
    // The copies type-check on their own, with no `@/` path mapping (as in the exported project's folder).
    const project = new Project({
      useInMemoryFileSystem: true,
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        jsx: ts.JsxEmit.Preserve,
        strict: true,
        noEmit: true,
        types: [],
      },
    });
    for (const [file, text] of Object.entries(result.files))
      project.createSourceFile(`/${file}`, text);
    const diagnostics = project
      .getPreEmitDiagnostics()
      .map((d) => ts.flattenDiagnosticMessageText(d.compilerObject.messageText, ' '));
    expect(diagnostics).toEqual([]);
  });

  it('a folder import of the source root itself through @/ (empty after the slash) is not-found, not a crash (boundary)', async () => {
    const root = await scratchSource({
      'tsconfig.json': TSCONFIG,
      'src/A.tsx': "import x from '@/';\nexport const A = x;\n",
    });
    const error = await collectError(
      collectSources({
        root,
        sourceDir: SOURCE,
        entries: [`${SOURCE}/src/A.tsx`],
        dependencies: {},
      }),
    );
    expect(error).toMatchObject({ specifier: '@/', reason: 'not-found' });
  });

  it('only the exact shared modules are shared: react/jsx-runtime passes, react-dom/server is unsupported-specifier', async () => {
    const root = await scratchSource({
      'src/A.tsx': "import 'react/jsx-runtime';\nimport 'react-dom/client';\nexport const A = 1;\n",
      'src/B.tsx':
        "import { renderToString } from 'react-dom/server';\nexport const B = renderToString;\n",
    });
    const ok = await collectSources({
      root,
      sourceDir: SOURCE,
      entries: [`${SOURCE}/src/A.tsx`],
      dependencies: {},
    });
    expect(ok.packages).toEqual({});
    const error = await collectError(
      collectSources({
        root,
        sourceDir: SOURCE,
        entries: [`${SOURCE}/src/B.tsx`],
        dependencies: {},
      }),
    );
    expect(error).toMatchObject({
      code: 'UNSUPPORTED_SOURCE_FILE',
      file: `${SOURCE}/src/B.tsx`,
      specifier: 'react-dom/server',
      reason: 'unsupported-specifier',
    });
  });

  it('dynamic import() and require() are followed too', async () => {
    const root = await scratchSource({
      'src/A.tsx':
        "const lazy = () => import('./B');\nconst c = require('clsx');\nexport const A = [lazy, c];\n",
      'src/B.tsx': 'export const B = 1;\n',
    });
    const result = await collectSources({
      root,
      sourceDir: SOURCE,
      entries: [`${SOURCE}/src/A.tsx`],
      dependencies: { clsx: '2.1.1' },
    });
    expect(Object.keys(result.files)).toEqual([`${SOURCE}/src/A.tsx`, `${SOURCE}/src/B.tsx`]);
    expect(result.packages).toEqual({ clsx: '2.1.1' });
  });
});
