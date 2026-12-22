import type { CanvasDocument, Page } from '@linkly/ir';
import {
  createRegistry,
  defineComponent,
  type ComponentPack,
  type ProviderSpec,
  type Registry,
} from '@linkly/registry';
import { BASE_CSS } from '@linkly/style';
import { describe, expect, it } from 'vitest';
import {
  CodegenError,
  generateProject,
  planProjectWrite,
  viteReactAdapter,
  type FrameworkAdapter,
  type GeneratedProject,
} from './index';
import { manifest, node, pack, pageDoc, text } from './test-helpers';

const BUTTON_SOURCE = 'export function Button() {\n  return <button />;\n}\n';
const CARD_SOURCE = 'export function Card() {\n  return <div />;\n}\n';

/** `kit`: Button and Card with sources and kit.css; extra fields override. */
function kitPack(extra: Partial<ComponentPack> = {}): ComponentPack {
  return {
    id: 'kit',
    version: '1.0.0',
    dependencies: {},
    components: [manifest({ name: 'Button' }), manifest({ name: 'Card' })].map((m) =>
      defineComponent({ displayName: m.name }, m),
    ),
    source: {
      files: {
        'src/design/components/Button.tsx': BUTTON_SOURCE,
        'src/design/components/Card.tsx': CARD_SOURCE,
        'src/design/kit.css': '.kit {}\n',
      },
      globalCss: ['src/design/kit.css'],
    },
    ...extra,
  };
}

/** An npm library pack: its component imports from a package, no source. */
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

function registryOf(...packs: ComponentPack[]): Registry {
  const registry = createRegistry();
  for (const p of packs) registry.registerPack(p);
  return registry;
}

/** Pages `id → [name, route]`, each an empty frame root; `nodes` add more. */
function docWithPages(pages: Record<string, [string, string]>): CanvasDocument {
  const doc = pageDoc([], []);
  doc.pages = {};
  doc.nodes = {};
  for (const [id, [name, route]] of Object.entries(pages)) {
    doc.pages[id] = { id, name, route, root: `${id}_root` } satisfies Page;
    doc.nodes[`${id}_root`] = node(`${id}_root`);
  }
  return doc;
}

const usingButton = (): CanvasDocument =>
  pageDoc(['b'], [pack('b', 'Button', {}, 'kit')], { name: 'Home' });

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

describe('generateProject: files', () => {
  it('gives every file of a one-page project, sorted, with its kind', async () => {
    const project = await generateProject(usingButton(), { registry: registryOf(kitPack()) });
    expect(project.files.map((f) => [f.path, f.kind])).toEqual([
      ['index.html', 'developer'],
      ['linkly.packs.json', 'replaced'],
      ['package.json', 'merged'],
      ['src/App.tsx', 'generated'],
      ['src/design/base.css', 'generated'],
      ['src/design/components/Button.tsx', 'generated'],
      ['src/design/kit.css', 'generated'],
      ['src/design/tokens.css', 'generated'],
      ['src/main.tsx', 'developer'],
      ['src/pages/Home/Home.module.css', 'generated'],
      ['src/pages/Home/Home.module.css.d.ts', 'generated'],
      ['src/pages/Home/Home.tsx', 'developer'],
      ['src/pages/Home/Home.view.tsx', 'generated'],
      ['src/routes.tsx', 'generated'],
      ['tsconfig.json', 'developer'],
      ['vite.config.ts', 'developer'],
    ]);
  });

  it('puts an lc-hash header on generated files: // for .ts/.tsx, /* */ for .css', async () => {
    const project = await generateProject(usingButton(), { registry: registryOf(kitPack()) });
    for (const file of project.files.filter((f) => f.kind === 'generated')) {
      const pattern = file.path.endsWith('.css')
        ? /^\/\* 자동 생성 파일\. 캔버스에서 수정하세요\. \*\/\n\/\* lc-hash: [0-9a-f]{16} \*\/\n/
        : /^\/\/ 자동 생성 파일\. 캔버스에서 수정하세요\.\n\/\/ lc-hash: [0-9a-f]{16}\n/;
      expect(file.content, file.path).toMatch(pattern);
    }
    for (const file of project.files.filter((f) => f.kind !== 'generated')) {
      expect(file.content, file.path).not.toContain('lc-hash');
    }
    expect(bodyOf(project, 'src/design/components/Button.tsx')).toBe(BUTTON_SOURCE);
    expect(bodyOf(project, 'src/design/base.css')).toBe(BASE_CSS);
    expect(bodyOf(project, 'src/design/base.css')).toContain('body {\n  margin: 0;');
  });

  it('writes the tokens as CSS variables', async () => {
    const doc = usingButton();
    doc.tokens = {
      'color.primary': { type: 'color', value: '#2563eb' },
      'space.4': { type: 'number', value: 16, unit: 'px' },
    };
    const project = await generateProject(doc, { registry: registryOf(kitPack()) });
    expect(bodyOf(project, 'src/design/tokens.css')).toBe(
      ':root {\n  --color-primary: #2563eb;\n  --space-4: 16px;\n}\n',
    );
  });

  it('changes one line of the tokens.css body and no other file when a token used only in styles changes value', async () => {
    const doc = pageDoc(
      ['box'],
      [node('box', { style: { background: { token: 'color.brand' } } })],
    );
    doc.tokens = {
      'color.brand': { type: 'color', value: '#2357d9' },
      'space.4': { type: 'number', value: 16, unit: 'px' },
    };
    const registry = registryOf(kitPack());
    const before = await generateProject(doc, { registry });
    const after = await generateProject(
      { ...doc, tokens: { ...doc.tokens, 'color.brand': { type: 'color', value: '#d92357' } } },
      { registry },
    );
    expect(paths(after)).toEqual(paths(before));
    const changed = paths(before).filter(
      (path) => fileOf(before, path).content !== fileOf(after, path).content,
    );
    expect(changed).toEqual(['src/design/tokens.css']);
    const oldLines = bodyOf(before, 'src/design/tokens.css').split('\n');
    const newLines = bodyOf(after, 'src/design/tokens.css').split('\n');
    expect(newLines).toHaveLength(oldLines.length);
    const differing = oldLines.flatMap((line, i) =>
      line === newLines[i] ? [] : [[line, newLines[i]]],
    );
    expect(differing).toEqual([['  --color-brand: #2357d9;', '  --color-brand: #d92357;']]);
  });

  it('is the exception: a token used in a pack prop is inlined, so the page file changes too', async () => {
    const doc = pageDoc(
      ['b'],
      [pack('b', 'Button', { props: { label: { token: 'copy.cta' } } }, 'kit')],
    );
    doc.tokens = { 'copy.cta': { type: 'string', value: '시작' } };
    const button = manifest({ name: 'Button', props: { label: { type: 'text' } } });
    const registry = registryOf(
      kitPack({ components: [defineComponent({ displayName: 'Button' }, button)] }),
    );
    const before = await generateProject(doc, { registry });
    const after = await generateProject(
      { ...doc, tokens: { 'copy.cta': { type: 'string', value: '가입' } } },
      { registry },
    );
    const changed = paths(before).filter(
      (path) => fileOf(before, path).content !== fileOf(after, path).content,
    );
    expect(changed).toContain('src/design/tokens.css');
    const inlined = changed.filter((path) => fileOf(after, path).content.includes('"가입"'));
    expect(inlined.length).toBeGreaterThan(0);
    expect(inlined).not.toContain('src/design/tokens.css');
  });

  it('gives the developer files their fixed content', async () => {
    const project = await generateProject(usingButton(), { registry: registryOf(kitPack()) });
    expect(fileOf(project, 'index.html').content).toContain('<div id="root"></div>');
    expect(fileOf(project, 'index.html').content).toContain(
      '<script type="module" src="/src/main.tsx"></script>',
    );
    const main = fileOf(project, 'src/main.tsx').content;
    expect(main).toContain("import { createRoot } from 'react-dom/client';");
    expect(main).toContain(
      'createRoot(root).render(\n  <StrictMode>\n    <App />\n  </StrictMode>,\n);',
    );
    const vite = fileOf(project, 'vite.config.ts').content;
    expect(vite).toContain("import react from '@vitejs/plugin-react';");
    expect(vite).toContain("resolve: { alias: { '@': '/src' } },");
    const tsconfig = JSON.parse(fileOf(project, 'tsconfig.json').content) as {
      compilerOptions: Record<string, unknown>;
      include: string[];
    };
    expect(tsconfig.compilerOptions).toMatchObject({
      strict: true,
      noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true,
      jsx: 'react-jsx',
      moduleResolution: 'bundler',
      paths: { '@/*': ['./src/*'] },
      types: ['vite/client'],
    });
    expect(tsconfig.include).toEqual(['src']);
  });

  it('copies only used sources: Card unused, an npm pack copies nothing but adds its dependency', async () => {
    const doc = pageDoc(
      ['b', 'c'],
      [pack('b', 'Button', {}, 'kit'), pack('c', 'Chart', {}, 'lib')],
    );
    const project = await generateProject(doc, { registry: registryOf(kitPack(), libPack('lib')) });
    expect(paths(project).filter((p) => p.startsWith('src/design/'))).toEqual([
      'src/design/base.css',
      'src/design/components/Button.tsx',
      'src/design/kit.css',
      'src/design/tokens.css',
    ]);
    const pkg = JSON.parse(fileOf(project, 'package.json').content) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies['lib-lib']).toBe('2.0.0');
  });

  it('uses a pack used only inside a local component', async () => {
    const doc = pageDoc(
      ['i'],
      [
        node('i', {
          kind: 'instance',
          component: { source: 'local', id: 'c1' },
          layout: { mode: 'none' },
        }),
        node('c1_root', { children: ['card'] }),
        pack('card', 'Card', {}, 'kit'),
      ],
    );
    doc.components = { c1: { id: 'c1', name: 'Box', root: 'c1_root', props: [] } };
    const project = await generateProject(doc, { registry: registryOf(kitPack()) });
    expect(paths(project)).toContain('src/design/components/Card.tsx');
    expect(paths(project)).not.toContain('src/design/components/Button.tsx');
  });

  it('is deterministic: the same document and registry give the same bytes', async () => {
    const a = await generateProject(usingButton(), { registry: registryOf(kitPack()) });
    const b = await generateProject(usingButton(), { registry: registryOf(kitPack()) });
    expect(b).toEqual(a);
    expect(a.files.length).toBeGreaterThan(0);
  });
});

describe('generateProject: routes', () => {
  it('routes three pages in page-id order to their developer components', async () => {
    const doc = docWithPages({
      p_c: ['Settings', '/settings'],
      p_a: ['Home', '/'],
      p_b: ['User Detail', '/users/:userId'],
    });
    const project = await generateProject(doc, { registry: registryOf() });
    expect(bodyOf(project, 'src/routes.tsx')).toBe(
      [
        "import { createBrowserRouter, type RouteObject } from 'react-router';",
        "import { Home } from './pages/Home/Home';",
        "import { UserDetail } from './pages/UserDetail/UserDetail';",
        "import { Settings } from './pages/Settings/Settings';",
        '',
        'export const routes: RouteObject[] = [',
        "  { path: '/', element: <Home /> },",
        "  { path: '/users/:userId', element: <UserDetail /> },",
        "  { path: '/settings', element: <Settings /> },",
        '];',
        '',
        'export const router = createBrowserRouter(routes);',
        '',
      ].join('\n'),
    );
  });

  it('renames the RouteObject type when a page has that name', async () => {
    const doc = docWithPages({ p1: ['Route Object', '/r'] });
    const routes = bodyOf(await generateProject(doc, { registry: registryOf() }), 'src/routes.tsx');
    expect(routes).toContain('type RouteObject as RouteObject2');
    expect(routes).toContain('export const routes: RouteObject2[] = [');
    expect(routes).toContain("import { RouteObject } from './pages/RouteObject/RouteObject';");
  });

  it.each([
    '/',
    '/a',
    '/a/b',
    '/a.b~c_d-e',
    '/.well-known',
    '/a/b..c',
    '/:id',
    '/users/:userId/posts/:p2',
  ])('accepts route %s', async (route) => {
    const doc = docWithPages({ p1: ['Home', route] });
    const project = await generateProject(doc, { registry: registryOf() });
    expect(bodyOf(project, 'src/routes.tsx')).toContain(`{ path: '${route}', element: <Home /> }`);
  });

  it.each([
    'users',
    '/a//b',
    '/a/',
    '/a b',
    '//',
    '/:1x',
    '/:',
    '/a?b',
    '/한글',
    '/.',
    '/..',
    '/a/..',
    '/a/./b',
    '/:user_id',
  ])('rejects route %s with INVALID_ROUTE naming the page', async (route) => {
    const doc = docWithPages({ p_ok: ['Ok', '/ok'], p_bad: ['Bad', route] });
    const error = await errorOf(generateProject(doc, { registry: registryOf() }));
    expect(error.code).toBe('INVALID_ROUTE');
    expect(error.message).toContain('page p_bad');
  });

  it('rejects two pages on one route with DUPLICATE_ROUTE naming both', async () => {
    const doc = docWithPages({ p1: ['Home', '/'], p2: ['Other', '/x'], p3: ['Start', '/'] });
    const error = await errorOf(generateProject(doc, { registry: registryOf() }));
    expect(error.code).toBe('DUPLICATE_ROUTE');
    expect(error.message).toBe('DUPLICATE_ROUTE: pages p1 ("/") and p3 ("/") match the same URLs');
  });

  // React Router matches paths case-insensitively, and any :param name matches the same segment.
  it.each<[string, string]>([
    ['/Users', '/users'],
    ['/u/:a', '/u/:b'],
    ['/U/:Id/posts', '/u/:id/POSTS'],
  ])('rejects %s and %s as one route with DUPLICATE_ROUTE', async (first, second) => {
    const doc = docWithPages({ p1: ['One', first], p2: ['Two', second] });
    const error = await errorOf(generateProject(doc, { registry: registryOf() }));
    expect(error.code).toBe('DUPLICATE_ROUTE');
    expect(error.message).toBe(
      `DUPLICATE_ROUTE: pages p1 ("${first}") and p2 ("${second}") match the same URLs`,
    );
  });

  it('accepts a static and a dynamic segment at one place (/u/:id and /u/new)', async () => {
    const doc = docWithPages({ p1: ['Detail', '/u/:id'], p2: ['New', '/u/new'] });
    const routes = bodyOf(await generateProject(doc, { registry: registryOf() }), 'src/routes.tsx');
    expect(routes).toContain("{ path: '/u/:id', element: <Detail /> }");
    expect(routes).toContain("{ path: '/u/new', element: <New /> }");
  });

  it('rejects two pages whose component names collide with PAGE_NAME_COLLISION naming both', async () => {
    const doc = docWithPages({ p1: ['User List', '/a'], p2: ['user-list', '/b'] });
    const error = await errorOf(generateProject(doc, { registry: registryOf() }));
    expect(error.code).toBe('PAGE_NAME_COLLISION');
    expect(error.message).toBe(
      'PAGE_NAME_COLLISION: pages p1 and p2 both become the component UserList; rename one',
    );
  });

  it('with no pages: empty routes, the notice in App, no page files', async () => {
    const doc = docWithPages({});
    const project = await generateProject(doc, { registry: registryOf(kitPack()) });
    expect(bodyOf(project, 'src/routes.tsx')).toContain('export const routes: RouteObject[] = [];');
    expect(bodyOf(project, 'src/App.tsx')).toBe(
      [
        "import './design/base.css';",
        "import './design/tokens.css';",
        '',
        'export function App() {',
        '  return (',
        '    <main>',
        '      <p>페이지가 없습니다. 캔버스에서 페이지를 추가하세요.</p>',
        '    </main>',
        '  );',
        '}',
        '',
      ].join('\n'),
    );
    expect(paths(project).some((p) => p.startsWith('src/pages/'))).toBe(false);
  });

  it('uses the adapter it is given', async () => {
    const adapter: FrameworkAdapter = {
      id: 'probe',
      emitRoutes: async (pages) => ({
        path: 'src/routes.tsx',
        content: pages.map((p) => `${p.pageId} ${p.name} ${p.route}`).join('\n'),
        kind: 'generated',
      }),
    };
    const doc = docWithPages({ p2: ['B', '/b'], p1: ['A', '/a'] });
    const project = await generateProject(doc, { registry: registryOf(), adapter });
    expect(fileOf(project, 'src/routes.tsx').content).toBe('p1 A /a\np2 B /b');
    expect(viteReactAdapter.id).toBe('vite-react');
  });
});

describe('generateProject: design files and packs', () => {
  it('writes an empty tokens.css (header only) for a document without tokens', async () => {
    const project = await generateProject(usingButton(), { registry: registryOf(kitPack()) });
    expect(fileOf(project, 'src/design/tokens.css').content).toMatch(
      /^\/\* 자동 생성 파일\. 캔버스에서 수정하세요\. \*\/\n\/\* lc-hash: [0-9a-f]{16} \*\/\n$/,
    );
  });

  it('copies no design sources and wraps no providers when no pack is used', async () => {
    const provider: ProviderSpec = { importPath: 'kit/Theme', exportName: 'Theme' };
    const doc = pageDoc(['t'], [text('t', '안녕')]);
    const project = await generateProject(doc, {
      registry: registryOf(kitPack({ providers: [provider], dependencies: { kitdep: '1.0.0' } })),
    });
    expect(paths(project).filter((p) => p.startsWith('src/design/'))).toEqual([
      'src/design/base.css',
      'src/design/tokens.css',
    ]);
    const app = bodyOf(project, 'src/App.tsx');
    expect(app).not.toContain('Theme');
    expect(app).not.toContain('kit.css');
    expect(fileOf(project, 'package.json').content).not.toContain('kitdep');
  });

  it('names the node whose @/design/ component has no source file', async () => {
    const pack0 = kitPack({
      source: { files: { 'src/design/components/Card.tsx': CARD_SOURCE } },
    });
    const doc = pageDoc(['x', 'b'], [pack('x', 'Card', {}, 'kit'), pack('b', 'Button', {}, 'kit')]);
    const error = await errorOf(generateProject(doc, { registry: registryOf(pack0) }));
    expect(error.code).toBe('PACK_SOURCE_MISSING');
    expect(error.nodeId).toBe('b');
    expect(error.message).toContain(
      'none of the source files src/design/components/Button.tsx, src/design/components/Button.ts, src/design/components/Button/index.tsx, src/design/components/Button/index.ts',
    );
  });

  it('names the node when the pack has no source at all', async () => {
    const noSource = kitPack();
    delete noSource.source;
    const error = await errorOf(generateProject(usingButton(), { registry: registryOf(noSource) }));
    expect(error.code).toBe('PACK_SOURCE_MISSING');
    expect(error.nodeId).toBe('b');
  });

  it('rejects a pack source that would overwrite a generated file', async () => {
    const pack0 = kitPack({
      source: {
        files: {
          'src/design/components/Button.tsx': BUTTON_SOURCE,
          'src/design/tokens.css': ':root {}',
        },
        globalCss: ['src/design/tokens.css'],
      },
    });
    const error = await errorOf(generateProject(usingButton(), { registry: registryOf(pack0) }));
    expect(error.code).toBe('PACK_SOURCE_CONFLICT');
    expect(error.message).toContain('src/design/tokens.css');
  });

  it('rejects a pack file that differs from a generated file only in case', async () => {
    const pack0 = kitPack({
      source: {
        files: {
          'src/design/components/Button.tsx': BUTTON_SOURCE,
          'src/design/Tokens.css': ':root {}',
        },
        globalCss: ['src/design/Tokens.css'],
      },
    });
    const error = await errorOf(generateProject(usingButton(), { registry: registryOf(pack0) }));
    expect(error.code).toBe('PACK_SOURCE_CONFLICT');
    expect(error.message).toContain('src/design/Tokens.css');
    expect(error.message).toContain('src/design/tokens.css');
  });

  it('rejects two packs whose source paths differ only in case', async () => {
    const other = kitPack({
      id: 'kit2',
      components: [
        defineComponent(
          { displayName: 'Tag' },
          manifest({ name: 'Tag', importPath: '@/design/components/button' }),
        ),
      ],
      source: { files: { 'src/design/components/button.tsx': BUTTON_SOURCE } },
    });
    const doc = pageDoc(['b', 't'], [pack('b', 'Button', {}, 'kit'), pack('t', 'Tag', {}, 'kit2')]);
    const error = await errorOf(generateProject(doc, { registry: registryOf(kitPack(), other) }));
    expect(error.code).toBe('PACK_SOURCE_CONFLICT');
    expect(error.message).toBe(
      'PACK_SOURCE_CONFLICT: packs kit and kit2 have the source files src/design/components/Button.tsx and src/design/components/button.tsx',
    );
  });

  it('rejects a pack file that is another pack file’s folder', async () => {
    const other = kitPack({
      id: 'kit2',
      components: [
        defineComponent(
          { displayName: 'Tag' },
          manifest({ name: 'Tag', importPath: '@/design/components/Button.tsx/Tag' }),
        ),
      ],
      source: { files: { 'src/design/components/Button.tsx/Tag.tsx': BUTTON_SOURCE } },
    });
    const doc = pageDoc(['b', 't'], [pack('b', 'Button', {}, 'kit'), pack('t', 'Tag', {}, 'kit2')]);
    const error = await errorOf(generateProject(doc, { registry: registryOf(kitPack(), other) }));
    expect(error.code).toBe('PACK_SOURCE_CONFLICT');
    expect(error.message).toContain(
      'src/design/components/Button.tsx is also the folder of src/design/components/Button.tsx/Tag.tsx',
    );
  });

  it('rejects two packs with the same source path', async () => {
    const other = kitPack({
      id: 'kit2',
      components: [
        defineComponent(
          { displayName: 'Tag' },
          manifest({ name: 'Tag', importPath: '@/design/components/Button' }),
        ),
      ],
    });
    const doc = pageDoc(['b', 't'], [pack('b', 'Button', {}, 'kit'), pack('t', 'Tag', {}, 'kit2')]);
    const error = await errorOf(generateProject(doc, { registry: registryOf(kitPack(), other) }));
    expect(error.code).toBe('PACK_SOURCE_CONFLICT');
    expect(error.message).toContain('packs kit and kit2');
  });

  it('wraps used packs’ providers in registration order with JSON props, aliasing taken names', async () => {
    const a = libPack('a', {
      providers: [
        {
          importPath: 'a-lib',
          exportName: 'ThemeProvider',
          props: { theme: { mode: 'dark', n: [1, -2.5, null] } },
        },
        {
          importPath: 'a-lib/router',
          exportName: 'RouterProvider',
          props: { 'data-testid': 'root', on: true },
        },
      ],
    });
    const b = libPack('b', { providers: [{ importPath: 'b-lib', exportName: 'ThemeProvider' }] });
    const doc = pageDoc(['x', 'y'], [pack('x', 'Chart', {}, 'b'), pack('y', 'Chart', {}, 'a')]);
    const project = await generateProject(doc, { registry: registryOf(a, b) });
    const app = bodyOf(project, 'src/App.tsx');
    expect(app).toBe(
      [
        "import './design/base.css';",
        "import './design/tokens.css';",
        "import { RouterProvider } from 'react-router/dom';",
        "import { ThemeProvider } from 'a-lib';",
        "import { RouterProvider as RouterProvider2 } from 'a-lib/router';",
        "import { ThemeProvider as ThemeProvider2 } from 'b-lib';",
        "import { router } from './routes';",
        '',
        'export function App() {',
        '  return (',
        "    <ThemeProvider theme={{ mode: 'dark', n: [1, -2.5, null] }}>",
        "      <RouterProvider2 data-testid={'root'} on={true}>",
        '        <ThemeProvider2>',
        '          <RouterProvider router={router} />',
        '        </ThemeProvider2>',
        '      </RouterProvider2>',
        '    </ThemeProvider>',
        '  );',
        '}',
        '',
      ].join('\n'),
    );
  });

  it.each<[string, unknown]>([
    ['a function', () => 1],
    ['undefined', undefined],
    ['NaN', Number.NaN],
    ['a nested function', { a: [() => 1] }],
    ['a Date', new Date(0)],
  ])('rejects a provider prop that is %s with INVALID_PROVIDER_PROPS', async (_case, value) => {
    const registry = registryOf(
      libPack('a', { providers: [{ importPath: 'a-lib', exportName: 'P' }] }),
    );
    // The registry freezes props as given; swap in the bad value after it checked them.
    const [registered] = registry.packs();
    const bad = {
      ...registered!,
      providers: [{ importPath: 'a-lib', exportName: 'P', props: { v: value } }],
    };
    const fake = { get: registry.get, packs: () => [bad] };
    const doc = pageDoc(['x'], [pack('x', 'Chart', {}, 'a')]);
    const error = await errorOf(generateProject(doc, { registry: fake }));
    expect(error.code).toBe('INVALID_PROVIDER_PROPS');
    expect(error.message).toContain('pack a provider P prop v');
  });

  it('rejects a children provider prop', async () => {
    const registry = registryOf(
      libPack('a', {
        providers: [{ importPath: 'a-lib', exportName: 'P', props: { children: 'x' } }],
      }),
    );
    const doc = pageDoc(['x'], [pack('x', 'Chart', {}, 'a')]);
    const error = await errorOf(generateProject(doc, { registry }));
    expect(error.code).toBe('INVALID_PROVIDER_PROPS');
  });
});

describe('generateProject: package.json', () => {
  it('has the base dependencies and the used packs’, the generator’s react pin winning', async () => {
    const lib = libPack('lib', {
      dependencies: { react: '18.3.1', 'lib-lib': '2.0.0', typescript: '5.9.3' },
    });
    const doc = pageDoc(['c'], [pack('c', 'Chart', {}, 'lib')]);
    const project = await generateProject(doc, { registry: registryOf(lib) });
    expect(fileOf(project, 'package.json').content).toBe(
      `${JSON.stringify(
        {
          name: 'linkly-app',
          private: true,
          type: 'module',
          scripts: { dev: 'vite', build: 'tsc --noEmit && vite build' },
          dependencies: {
            'lib-lib': '2.0.0',
            react: '19.3.1',
            'react-dom': '19.3.1',
            'react-router': '8.5.2',
          },
          devDependencies: {
            '@types/react': '19.3.3',
            '@types/react-dom': '19.3.0',
            '@vitejs/plugin-react': '6.3.0',
            typescript: '6.0.3',
            vite: '8.4.1',
          },
        },
        null,
        2,
      )}\n`,
    );
  });

  it('leaves a generator devDependency a pack asks for (typescript) in devDependencies at 6.0.3', async () => {
    const lib = libPack('lib', { dependencies: { typescript: '5.9.3', vite: '7.0.0' } });
    const doc = pageDoc(['c'], [pack('c', 'Chart', {}, 'lib')]);
    const project = await generateProject(doc, { registry: registryOf(lib) });
    const pkg = JSON.parse(fileOf(project, 'package.json').content) as Record<
      'dependencies' | 'devDependencies',
      Record<string, string>
    >;
    expect(Object.hasOwn(pkg.dependencies, 'typescript')).toBe(false);
    expect(Object.hasOwn(pkg.dependencies, 'vite')).toBe(false);
    expect(pkg.devDependencies['typescript']).toBe('6.0.3');
    expect(pkg.devDependencies['vite']).toBe('8.4.1');
  });

  it('rejects two used packs that need one dependency at different versions', async () => {
    const a = libPack('a', { dependencies: { shared: '1.0.0' } });
    const b = libPack('b', { dependencies: { shared: '2.0.0' } });
    const doc = pageDoc(['x', 'y'], [pack('x', 'Chart', {}, 'a'), pack('y', 'Chart', {}, 'b')]);
    const error = await errorOf(generateProject(doc, { registry: registryOf(a, b) }));
    expect(error.code).toBe('DEPENDENCY_CONFLICT');
    expect(error.message).toBe('DEPENDENCY_CONFLICT: packs a and b need shared at 1.0.0 and 2.0.0');
  });

  it('accepts two packs that need one dependency at the same version', async () => {
    const a = libPack('a', { dependencies: { shared: '1.0.0' } });
    const b = libPack('b', { dependencies: { shared: '1.0.0' } });
    const doc = pageDoc(['x', 'y'], [pack('x', 'Chart', {}, 'a'), pack('y', 'Chart', {}, 'b')]);
    const project = await generateProject(doc, { registry: registryOf(a, b) });
    expect(fileOf(project, 'package.json').content).toContain('"shared": "1.0.0"');
  });

  it('wraps a style error in the tokens as STYLE_ERROR', async () => {
    const doc = usingButton();
    doc.tokens = {
      'a.b': { type: 'number', value: 1, unit: 'px' },
      'a-b': { type: 'number', value: 2, unit: 'px' },
    };
    const error = await errorOf(generateProject(doc, { registry: registryOf(kitPack()) }));
    expect(error.code).toBe('STYLE_ERROR');
    expect(error.message).toContain('TOKEN_NAME_COLLISION');
  });
});

describe('planProjectWrite', () => {
  const generate = () => generateProject(usingButton(), { registry: registryOf(kitPack()) });
  const diskOf = (project: GeneratedProject) =>
    new Map(project.files.map((f) => [f.path, f.content]));

  it('writes everything to an empty folder, with no notes', async () => {
    const project = await generate();
    const plan = await planProjectWrite(project, () => undefined);
    expect(plan.writes).toEqual(project.files);
    expect(plan.notes).toEqual([]);
  });

  it('second run: developer files skipped, generated and package.json unchanged', async () => {
    const project = await generate();
    const disk = diskOf(project);
    const plan = await planProjectWrite(await generate(), (path) => disk.get(path));
    expect(plan.writes).toEqual([]);
    expect(plan.conflicts).toEqual([]);
    expect(plan.skipped).toEqual([
      'index.html',
      'src/main.tsx',
      'src/pages/Home/Home.tsx',
      'tsconfig.json',
      'vite.config.ts',
    ]);
    expect(plan.unchanged).toContain('package.json');
    expect(plan.unchanged).toContain('src/routes.tsx');
    expect(plan.unchanged.length + plan.skipped.length).toBe(project.files.length);
  });

  it('merges an existing package.json: fields and order kept, missing deps added, other versions noted', async () => {
    const project = await generate();
    const existing = `${JSON.stringify(
      {
        name: 'my-app',
        version: '1.2.3',
        scripts: { start: 'vite' },
        dependencies: { axios: '1.0.0', 'react-router': '^7.0.0', zod: '4.0.0' },
        browserslist: ['defaults'],
      },
      null,
      4,
    )}\n`;
    const plan = await planProjectWrite(project, (path) =>
      path === 'package.json' ? existing : undefined,
    );
    const written = plan.writes.find((f) => f.path === 'package.json');
    expect(written?.kind).toBe('merged');
    const merged = JSON.parse(written?.content ?? '{}') as Record<string, Record<string, string>>;
    expect(Object.keys(merged)).toEqual([
      'name',
      'version',
      'scripts',
      'dependencies',
      'browserslist',
      'devDependencies',
    ]);
    expect(merged['scripts']).toEqual({ start: 'vite' });
    expect(Object.keys(merged['dependencies'] ?? {})).toEqual([
      'axios',
      'react',
      'react-dom',
      'react-router',
      'zod',
    ]);
    expect(merged['dependencies']?.['react-router']).toBe('^7.0.0');
    expect(written?.content).toMatch(/^\{\n {4}"name": "my-app",/);
    expect(plan.notes).toEqual(['react-router: 기존 ^7.0.0 유지(생성기는 8.5.2)']);
  });

  it('leaves a broken package.json alone as an INVALID_JSON conflict', async () => {
    const project = await generate();
    for (const broken of ['{ "name": ', '[]', 'null', '{"dependencies": []}']) {
      const plan = await planProjectWrite(project, (path) =>
        path === 'package.json' ? broken : undefined,
      );
      expect(plan.conflicts, broken).toEqual([{ path: 'package.json', reason: 'INVALID_JSON' }]);
      expect(plan.writes.some((f) => f.path === 'package.json')).toBe(false);
    }
  });

  it('keeps a hand-edited generated file as a MODIFIED conflict', async () => {
    const project = await generate();
    const disk = diskOf(project);
    disk.set('src/routes.tsx', `${disk.get('src/routes.tsx') ?? ''}// mine\n`);
    const plan = await planProjectWrite(project, (path) => disk.get(path));
    expect(plan.conflicts).toEqual([{ path: 'src/routes.tsx', reason: 'MODIFIED' }]);
  });
});
