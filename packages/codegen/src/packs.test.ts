// Pack data in the generated project (T4.0): src/design/theme.ts and the
// provider's themeProp, linkly.packs.json, and which pack sources are copied.
import type { CanvasDocument, PackRef, TokenValue } from '@linkly/ir';
import {
  createRegistry,
  defineComponent,
  type ComponentPack,
  type Registry,
  type ThemeSpec,
} from '@linkly/registry';
import { describe, expect, it } from 'vitest';
import { CodegenError, generateProject, planProjectWrite, type GeneratedProject } from './index';
import { manifest, pack, pageDoc } from './test-helpers';

const MUI_THEME: ThemeSpec = {
  factory: { importPath: '@mui/material/styles', exportName: 'createTheme' },
  map: {
    'palette.primary.main': { token: 'color.primary', type: 'color' },
    'shape.borderRadius': { token: 'radius.md', type: 'number' },
  },
};

const TOKENS: Record<string, TokenValue> = {
  'color.primary': { type: 'color', value: '#3366ff' },
  'radius.md': { type: 'number', value: 8, unit: 'px' },
};

/** An npm pack `id` with one component Chart from `<id>-lib`; `extra` overrides. */
function libPack(id: string, extra: Partial<ComponentPack> = {}): ComponentPack {
  return {
    id,
    version: '1.0.0',
    dependencies: { [`${id}-lib`]: '2.0.0' },
    components: [
      defineComponent(
        { displayName: 'Chart' },
        manifest({ name: 'Chart', importPath: `${id}-lib/Chart` }),
      ),
    ],
    ...extra,
  };
}

const muiPack = (extra: Partial<ComponentPack> = {}): ComponentPack =>
  libPack('mui', {
    theme: MUI_THEME,
    providers: [
      { importPath: '@mui/material/styles', exportName: 'ThemeProvider', themeProp: 'theme' },
    ],
    ...extra,
  });

function registryOf(...packs: ComponentPack[]): Registry {
  const registry = createRegistry();
  for (const p of packs) registry.registerPack(p);
  return registry;
}

/** One page using Chart of each pack in `packIds`, with `extra` document fields. */
const docUsing = (packIds: string[], extra: Partial<CanvasDocument> = {}): CanvasDocument =>
  pageDoc(
    packIds.map((_, i) => `c${i}`),
    packIds.map((id, i) => pack(`c${i}`, 'Chart', {}, id)),
    { tokens: TOKENS, ...extra },
  );

const fileOf = (project: GeneratedProject, path: string) => {
  const file = project.files.find((f) => f.path === path);
  if (file === undefined) throw new Error(`no ${path}`);
  return file;
};
const bodyOf = (project: GeneratedProject, path: string): string =>
  fileOf(project, path).content.split('\n').slice(2).join('\n');
const paths = (project: GeneratedProject): string[] => project.files.map((f) => f.path);

async function errorOf(promise: Promise<unknown>): Promise<CodegenError> {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(CodegenError);
  return error as CodegenError;
}

describe('generateProject: src/design/theme.ts', () => {
  it('calls the factory with the built theme, under the lc-hash header', async () => {
    const project = await generateProject(docUsing(['mui']), { registry: registryOf(muiPack()) });
    const file = fileOf(project, 'src/design/theme.ts');
    expect(file.kind).toBe('generated');
    expect(file.content).toMatch(/^\/\/ 자동 생성 파일\. 캔버스에서 수정하세요\.\n\/\/ lc-hash: /);
    expect(bodyOf(project, 'src/design/theme.ts')).toBe(
      [
        "import { createTheme } from '@mui/material/styles';",
        '',
        'export const theme = createTheme({',
        "  palette: { primary: { main: '#3366ff' } },",
        '  shape: { borderRadius: 8 },',
        '});',
        '',
      ].join('\n'),
    );
  });

  it('exports the object itself without a factory, and {} without tokens (boundary)', async () => {
    const plain = muiPack({ theme: { map: MUI_THEME.map } });
    const project = await generateProject(docUsing(['mui'], { tokens: {} }), {
      registry: registryOf(plain),
    });
    expect(bodyOf(project, 'src/design/theme.ts')).toBe('export const theme = {};\n');
  });

  it('exports one theme per themed pack, named after the pack, factory imports shared', async () => {
    const a = muiPack();
    const b = libPack('@acme/kit-2', {
      theme: {
        factory: { importPath: '@mui/material/styles', exportName: 'createTheme' },
        map: { 'palette.primary.main': { token: 'color.primary', type: 'color' } },
      },
    });
    const c = libPack('9lives', {
      theme: { map: { spacing: { token: 'radius.md', type: 'number' } } },
    });
    const project = await generateProject(docUsing(['mui', '@acme/kit-2', '9lives']), {
      registry: registryOf(a, b, c),
    });
    expect(bodyOf(project, 'src/design/theme.ts')).toBe(
      [
        "import { createTheme } from '@mui/material/styles';",
        '',
        'export const muiTheme = createTheme({',
        "  palette: { primary: { main: '#3366ff' } },",
        '  shape: { borderRadius: 8 },',
        '});',
        "export const acmeKit2Theme = createTheme({ palette: { primary: { main: '#3366ff' } } });",
        'export const pack9livesTheme = { spacing: 8 };',
        '',
      ].join('\n'),
    );
  });

  it('aliases a factory named like a theme export', async () => {
    const odd = libPack('odd', {
      theme: { factory: { importPath: 'odd-lib', exportName: 'theme' }, map: {} },
    });
    const project = await generateProject(docUsing(['odd']), { registry: registryOf(odd) });
    expect(bodyOf(project, 'src/design/theme.ts')).toBe(
      "import { theme as theme2 } from 'odd-lib';\n\nexport const theme = theme2({});\n",
    );
  });

  it('writes no theme.ts when the themed pack is registered but not used', async () => {
    const project = await generateProject(docUsing(['plain']), {
      registry: registryOf(muiPack(), libPack('plain')),
    });
    expect(paths(project)).not.toContain('src/design/theme.ts');
    expect(bodyOf(project, 'src/App.tsx')).not.toContain('theme');
  });

  it('fails with INVALID_THEME_TOKEN when a token has the wrong type', async () => {
    const doc = docUsing(['mui'], {
      tokens: { ...TOKENS, 'color.primary': { type: 'number', value: 1, unit: 'none' } },
    });
    const error = await errorOf(generateProject(doc, { registry: registryOf(muiPack()) }));
    expect(error.code).toBe('INVALID_THEME_TOKEN');
    expect(error.message).toContain('pack mui');
    expect(error.message).toContain('palette.primary.main');
  });
});

describe('generateProject: App.tsx themeProp', () => {
  it('imports the theme and passes it in the provider’s themeProp, after its JSON props', async () => {
    const withProps = muiPack({
      providers: [
        {
          importPath: '@mui/material/styles',
          exportName: 'ThemeProvider',
          themeProp: 'theme',
          props: { 'data-x': 1 },
        },
      ],
    });
    const project = await generateProject(docUsing(['mui']), { registry: registryOf(withProps) });
    expect(bodyOf(project, 'src/App.tsx')).toBe(
      [
        "import './design/base.css';",
        "import './design/tokens.css';",
        "import { RouterProvider } from 'react-router/dom';",
        "import { ThemeProvider } from '@mui/material/styles';",
        "import { theme } from './design/theme';",
        "import { router } from './routes';",
        '',
        'export function App() {',
        '  return (',
        '    <ThemeProvider data-x={1} theme={theme}>',
        '      <RouterProvider router={router} />',
        '    </ThemeProvider>',
        '  );',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('gives each themed pack’s provider its own theme, aliasing a taken name', async () => {
    const a = muiPack({
      providers: [{ importPath: 'mui-lib', exportName: 'muiTheme', themeProp: 'value' }],
    });
    const b = libPack('kit', {
      theme: { map: {} },
      providers: [{ importPath: 'kit-lib', exportName: 'Provider', themeProp: 'theme' }],
    });
    const project = await generateProject(docUsing(['mui', 'kit']), { registry: registryOf(a, b) });
    const app = bodyOf(project, 'src/App.tsx');
    // The provider takes the local name MuiTheme; the theme export muiTheme is free.
    expect(app).toContain("import { kitTheme, muiTheme } from './design/theme';");
    expect(app).toContain('<MuiTheme value={muiTheme}>');
    expect(app).toContain('<Provider theme={kitTheme}>');
  });

  it('keeps the theme name when a provider is exported as theme (it is imported as Theme)', async () => {
    const a = muiPack({
      providers: [{ importPath: 'mui-lib', exportName: 'theme', themeProp: 'value' }],
    });
    const project = await generateProject(docUsing(['mui']), { registry: registryOf(a) });
    const app = bodyOf(project, 'src/App.tsx');
    expect(app).toContain("import { theme as Theme } from 'mui-lib';");
    expect(app).toContain("import { theme } from './design/theme';");
    expect(app).toContain('<Theme value={theme}>');
  });

  it('refuses a themeProp provider of a pack without theme (registry bypassed)', async () => {
    const registry = registryOf(libPack('a'));
    const [registered] = registry.packs();
    const bad = {
      ...registered!,
      providers: [{ importPath: 'a-lib', exportName: 'P', themeProp: 'theme' }],
    };
    const fake = { get: registry.get, packs: () => [bad] };
    const error = await errorOf(generateProject(docUsing(['a']), { registry: fake }));
    expect(error.code).toBe('INVALID_PROVIDER_PROPS');
  });
});

describe('generateProject: src/design/pack-vars.css', () => {
  const PATH = 'src/design/pack-vars.css';
  const cssPack = (id: string, cssVars: ComponentPack['cssVars']): ComponentPack =>
    libPack(id, {
      ...(cssVars !== undefined && { cssVars }),
      source: {
        files: { [`src/styles/${id}.css`]: '.x {}\n' },
        globalCss: [`src/styles/${id}.css`],
      },
    });
  const primary = { '--primary': { token: 'color.primary', type: 'color' } } as const;

  it('has each used pack’s token values in pack order, imported after every global CSS', async () => {
    const registry = registryOf(
      cssPack('zed', { '--radius': { token: 'radius.md', type: 'number' } }),
      cssPack('acme', primary),
      cssPack('unused', { '--unused': { token: 'radius.md', type: 'number' } }),
    );
    const project = await generateProject(docUsing(['acme', 'zed']), { registry });
    expect(fileOf(project, PATH).kind).toBe('generated');
    expect(bodyOf(project, PATH)).toBe(
      ':root:root {\n  --radius: 8px;\n}\n:root:root {\n  --primary: #3366ff;\n}\n',
    );
    const app = bodyOf(project, 'src/App.tsx');
    expect(app.split('\n').filter((line) => line.includes('.css'))).toEqual([
      "import './design/base.css';",
      "import './design/tokens.css';",
      "import './styles/zed.css';",
      "import './styles/acme.css';",
      "import './design/pack-vars.css';",
    ]);
  });

  it('is neither written nor imported without tokens or without cssVars (boundary)', async () => {
    const registry = registryOf(cssPack('acme', primary), cssPack('plain', undefined));
    for (const doc of [docUsing(['acme'], { tokens: {} }), docUsing(['plain'])]) {
      const project = await generateProject(doc, { registry });
      expect(paths(project)).not.toContain(PATH);
      expect(bodyOf(project, 'src/App.tsx')).not.toContain('pack-vars');
    }
  });

  it('leaves out a token of the wrong type instead of failing (error)', async () => {
    const doc = docUsing(['acme'], {
      tokens: { 'color.primary': { type: 'number', value: 1, unit: 'none' } },
    });
    const project = await generateProject(doc, { registry: registryOf(cssPack('acme', primary)) });
    expect(paths(project)).not.toContain(PATH);
  });
});

describe('generateProject: linkly.packs.json', () => {
  const REF_A: PackRef = { version: '5.0.0', adapter: '0.1.0', sha256: 'a'.repeat(64) };
  const REF_B: PackRef = {
    cssSha256: 'c'.repeat(64),
    sha256: 'b'.repeat(64),
    adapter: '0.2.0',
    version: '1.0.0-beta.1',
  };

  it('lists the pinned packs by id in order, fields in a fixed order, 2-space indent and final newline', async () => {
    // No node uses a pack: the file lists the pins all the same (it is the lock file).
    const doc = docUsing([], { packs: { zeta: REF_B, alpha: REF_A } });
    const project = await generateProject(doc, { registry: registryOf(libPack('plain')) });
    const file = fileOf(project, 'linkly.packs.json');
    expect(file.kind).toBe('replaced');
    expect(file.content).toBe(
      [
        '{',
        '  "packs": {',
        '    "alpha": {',
        '      "version": "5.0.0",',
        '      "adapter": "0.1.0",',
        `      "sha256": "${'a'.repeat(64)}"`,
        '    },',
        '    "zeta": {',
        '      "version": "1.0.0-beta.1",',
        '      "adapter": "0.2.0",',
        `      "sha256": "${'b'.repeat(64)}",`,
        `      "cssSha256": "${'c'.repeat(64)}"`,
        '    }',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('writes no file without packs or with an empty packs record', async () => {
    const registry = registryOf(libPack('plain'));
    const without = await generateProject(docUsing([]), { registry });
    const empty = await generateProject(docUsing([], { packs: {} }), { registry });
    expect(paths(without)).not.toContain('linkly.packs.json');
    expect(paths(empty)).not.toContain('linkly.packs.json');
  });

  it('is rewritten over a hand edit, unchanged when equal, and left on disk once no pack is pinned', async () => {
    const registry = registryOf(libPack('plain'));
    const pinned = await generateProject(docUsing([], { packs: { alpha: REF_A } }), {
      registry,
    });
    const content = fileOf(pinned, 'linkly.packs.json').content;
    const edited = await planProjectWrite(pinned, (path) =>
      path === 'linkly.packs.json' ? '{ "packs": {} }\n' : undefined,
    );
    expect(edited.writes.map((f) => f.path)).toContain('linkly.packs.json');
    expect(edited.conflicts).toEqual([]);
    const same = await planProjectWrite(pinned, (path) =>
      path === 'linkly.packs.json' ? content.replace(/\n/g, '\r\n') : undefined,
    );
    expect(same.unchanged).toContain('linkly.packs.json');
    expect(same.writes.map((f) => f.path)).not.toContain('linkly.packs.json');
    const unpinned = await generateProject(docUsing([]), { registry });
    const after = await planProjectWrite(unpinned, (path) =>
      path === 'linkly.packs.json' ? content : undefined,
    );
    expect([...after.writes, ...after.conflicts].map((f) => f.path)).not.toContain(
      'linkly.packs.json',
    );
  });
});

describe('generateProject: pack sources', () => {
  const SRC = 'export const X = 1;\n';
  /** `kit` with components A (`@/kit/A`), B (`@/kit/B`), C (`@/kit/C`) and `files`. */
  const kit = (source: ComponentPack['source']): ComponentPack => ({
    id: 'kit',
    version: '1.0.0',
    dependencies: {},
    components: ['A', 'B', 'C'].map((name) =>
      defineComponent({ displayName: name }, manifest({ name, importPath: `@/kit/${name}` })),
    ),
    ...(source !== undefined && { source }),
  });
  const docOf = (...names: string[]) =>
    pageDoc(
      names.map((name) => name.toLowerCase()),
      names.map((name) => pack(name.toLowerCase(), name, {}, 'kit')),
    );

  it('finds src/<p>.tsx, src/<p>.ts, src/<p>/index.tsx, then src/<p>/index.ts', async () => {
    const source = {
      files: {
        'src/kit/A.tsx': SRC,
        'src/kit/A.ts': SRC,
        'src/kit/B.ts': SRC,
        'src/kit/B/index.tsx': SRC,
        'src/kit/C/index.tsx': SRC,
        'src/kit/C/index.ts': SRC,
      },
    };
    const project = await generateProject(docOf('A', 'B', 'C'), {
      registry: registryOf(kit(source)),
    });
    const copied = paths(project).filter((path) => path.startsWith('src/kit/'));
    expect(copied).toEqual(['src/kit/A.tsx', 'src/kit/B.ts', 'src/kit/C/index.tsx']);
    expect(bodyOf(project, 'src/kit/B.ts')).toBe(SRC);
  });

  it('copies src/lib/index.ts for a file that imports @/lib', async () => {
    const index = 'export const cn = () => null;\n';
    const source = {
      files: {
        'src/kit/A.tsx': "import { cn } from '@/lib';\nexport const A = cn;\n",
        'src/lib/index.ts': index,
      },
    };
    const project = await generateProject(docOf('A'), { registry: registryOf(kit(source)) });
    expect(bodyOf(project, 'src/lib/index.ts')).toBe(index);
  });

  it('copies always files whenever the pack is used, a JSON file as a developer file', async () => {
    const source = {
      files: {
        'src/kit/A.tsx': SRC,
        'src/lib/utils.ts': SRC,
        'components.json': '{ "style": "new-york" }\n',
        'postcss.config.mjs': 'export default {};\n',
      },
      always: ['src/lib/utils.ts', 'components.json', 'postcss.config.mjs'],
    };
    const project = await generateProject(docOf('A'), { registry: registryOf(kit(source)) });
    expect(fileOf(project, 'components.json')).toEqual({
      path: 'components.json',
      content: '{ "style": "new-york" }\n',
      kind: 'developer',
    });
    expect(fileOf(project, 'src/lib/utils.ts').kind).toBe('generated');
    expect(bodyOf(project, 'src/lib/utils.ts')).toBe(SRC);
    expect(fileOf(project, 'postcss.config.mjs').content).toMatch(/^\/\/ 자동 생성 파일/);
    const unused = await generateProject(pageDoc([], []), { registry: registryOf(kit(source)) });
    expect(paths(unused)).not.toContain('src/lib/utils.ts');
    expect(paths(unused)).not.toContain('components.json');
  });

  it('imports root-keyed globalCss from App.tsx relative to src/', async () => {
    const source = {
      files: { 'src/kit/A.tsx': SRC, 'src/styles/kit.css': '.k {}\n' },
      globalCss: ['src/styles/kit.css'],
    };
    const project = await generateProject(docOf('A'), { registry: registryOf(kit(source)) });
    expect(bodyOf(project, 'src/App.tsx')).toContain("import './styles/kit.css';");
    expect(paths(project)).toContain('src/styles/kit.css');
  });

  it('copies the pack files a copied file imports from @/, and theirs, each once', async () => {
    const source = {
      files: {
        'src/kit/A.tsx': [
          "import { B } from '@/kit/B';",
          'import "@/kit/a.css";',
          "import type { T } from '@/lib/types';",
          "import React from 'react';",
          "// import { C } from '@/kit/C';",
          'export const A = B;',
          '',
        ].join('\n'),
        // B and utils import each other: the walk ends all the same.
        'src/kit/B.tsx': "export { u as B } from '@/lib/utils';\n",
        'src/lib/utils.ts': "import '@/kit/B';\nexport const u = 1;\n",
        'src/lib/types/index.tsx': 'export type T = 1;\n',
        'src/kit/a.css': '.a {}\n',
        'src/kit/C.tsx': SRC,
      },
      always: ['src/lib/utils.ts'],
    };
    const project = await generateProject(docOf('A'), { registry: registryOf(kit(source)) });
    expect(paths(project).filter((path) => /^src\/(kit|lib)\//.test(path))).toEqual([
      'src/kit/A.tsx',
      'src/kit/B.tsx',
      'src/kit/a.css',
      'src/lib/types/index.tsx',
      'src/lib/utils.ts',
    ]);
  });

  it('copies a file that imports nothing alone (boundary)', async () => {
    const source = { files: { 'src/kit/A.tsx': SRC, 'src/kit/B.tsx': SRC } };
    const project = await generateProject(docOf('A'), { registry: registryOf(kit(source)) });
    expect(paths(project).filter((path) => path.startsWith('src/kit/'))).toEqual(['src/kit/A.tsx']);
  });

  it('refuses an @/ import the pack has no file for, naming both files (error)', async () => {
    const source = {
      files: {
        'src/kit/A.tsx': "import { B } from '@/kit/B';\nexport const A = B;\n",
        'src/kit/B.tsx': "import { cn } from '@/lib/utils';\nexport const B = cn;\n",
      },
    };
    const error = await errorOf(generateProject(docOf('A'), { registry: registryOf(kit(source)) }));
    expect(error.code).toBe('PACK_SOURCE_MISSING');
    expect(error.nodeId).toBe('a');
    expect(error.message).toContain('src/kit/B.tsx of pack kit imports @/lib/utils');
    expect(error.message).toContain('src/lib/utils.ts');
  });

  it('looks for no source for an npm importPath', async () => {
    const project = await generateProject(docUsing(['lib']), {
      registry: registryOf(libPack('lib')),
    });
    expect(paths(project).filter((path) => path.includes('lib-lib'))).toEqual([]);
  });

  it('names all four candidates when none is there', async () => {
    const error = await errorOf(
      generateProject(docOf('C'), {
        registry: registryOf(kit({ files: { 'src/kit/A.tsx': SRC } })),
      }),
    );
    expect(error.code).toBe('PACK_SOURCE_MISSING');
    expect(error.nodeId).toBe('c');
    expect(error.message).toContain(
      'src/kit/C.tsx, src/kit/C.ts, src/kit/C/index.tsx, src/kit/C/index.ts',
    );
  });
});
