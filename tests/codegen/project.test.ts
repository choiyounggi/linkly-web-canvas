// Generates whole projects from the fixture documents with the ui-kit
// manifests and sources (stand-in components: no React here), keeps routes/App/package.json as golden files and
// type-checks the login project the way its own tsconfig would.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CodegenError,
  generateProject,
  planProjectWrite,
  type GeneratedProject,
} from '../../packages/codegen/src/index';
import { parseDocument, type CanvasDocument } from '../../packages/ir/src/index';
import {
  createRegistry,
  defineComponent,
  type ComponentPack,
  type Registry,
} from '../../packages/registry/src/index';
import { manifests } from '../../packages/ui-kit/src/manifests';
import { UI_KIT_SOURCES } from '../../packages/ui-kit/src/sources.generated';
import { UI_KIT_CSS } from '../../packages/ui-kit/src/styles';
import { formatDiagnostics, typecheck } from './typecheck';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** A fixture; `prefix` goes in front of every node id (to put fixtures side by side). */
function loadFixture(name: string, prefix = ''): CanvasDocument {
  const text = readFileSync(`${REPO}fixtures/documents/${name}.json`, 'utf8');
  const raw: unknown = JSON.parse(text.replaceAll('"n_', `"${prefix}n_`));
  const parsed = parseDocument(raw);
  if (!parsed.ok) throw new Error(`${name}.json: ${JSON.stringify(parsed.issues)}`);
  return parsed.doc;
}

/** The ui-kit pack as pack.ts builds it, components replaced by stand-ins. */
function uiKitPack(): ComponentPack {
  return {
    id: '@linkly/ui-kit',
    version: '0.1.0',
    dependencies: { react: '^19.0.0' },
    source: { files: { ...UI_KIT_SOURCES, 'ui-kit.css': UI_KIT_CSS }, globalCss: ['ui-kit.css'] },
    components: Object.values(manifests).map((m) => defineComponent({ displayName: m.name }, m)),
  };
}

function uiKitRegistry(): Registry {
  const registry = createRegistry();
  registry.registerPack(uiKitPack());
  return registry;
}

const generate = (doc: CanvasDocument, registry = uiKitRegistry()) =>
  generateProject(doc, { registry });

const contentOf = (project: GeneratedProject, path: string): string => {
  const file = project.files.find((f) => f.path === path);
  if (file === undefined) throw new Error(`no ${path}`);
  return file.content;
};

/** The project's .ts/.tsx files and tsconfig paths, as the type checker sees them. */
const sources = (project: GeneratedProject): Record<string, string> =>
  Object.fromEntries(
    project.files.filter((f) => /\.tsx?$/.test(f.path)).map((f) => [f.path, f.content]),
  );

/** The ui-kit components the login fixture uses. */
const LOGIN_COMPONENTS = ['Button', 'Heading', 'Input', 'Link'];

/** Three fixtures' pages in one document (page ids and routes kept, node ids prefixed). */
function threePages(): CanvasDocument {
  const docs = ['login', 'dashboard', 'table'].map((name) => loadFixture(name, `${name}_`));
  const merged = docs.reduce((acc, doc) => ({
    ...acc,
    pages: { ...acc.pages, ...doc.pages },
    nodes: { ...acc.nodes, ...doc.nodes },
    tokens: { ...acc.tokens, ...doc.tokens },
  }));
  const parsed = parseDocument(merged);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.doc;
}

describe('generateProject (fixtures, ui-kit pack)', () => {
  it('login: every file with its kind, sorted by path', async () => {
    const project = await generate(loadFixture('login'));
    expect(project.files.map((f) => [f.path, f.kind])).toEqual([
      ['index.html', 'developer'],
      ['package.json', 'merged'],
      ['src/App.tsx', 'generated'],
      ['src/design/base.css', 'generated'],
      ['src/design/components/Button.tsx', 'generated'],
      ['src/design/components/Heading.tsx', 'generated'],
      ['src/design/components/Input.tsx', 'generated'],
      ['src/design/components/Link.tsx', 'generated'],
      ['src/design/tokens.css', 'generated'],
      ['src/design/ui-kit.css', 'generated'],
      ['src/main.tsx', 'developer'],
      ['src/pages/Login/Login.module.css', 'generated'],
      ['src/pages/Login/Login.module.css.d.ts', 'generated'],
      ['src/pages/Login/Login.tsx', 'developer'],
      ['src/pages/Login/Login.view.tsx', 'generated'],
      ['src/routes.tsx', 'generated'],
      ['tsconfig.json', 'developer'],
      ['vite.config.ts', 'developer'],
    ]);
  });

  it('login: routes.tsx, App.tsx and package.json match their golden files', async () => {
    const project = await generate(loadFixture('login'));
    for (const path of ['src/routes.tsx', 'src/App.tsx', 'package.json']) {
      const name = path.split('/').at(-1) as string;
      await expect(contentOf(project, path)).toMatchFileSnapshot(
        `./__golden__/login/project/${name}.snap`,
      );
    }
  });

  it('login: the whole project type-checks with its own tsconfig settings, no diagnostics', async () => {
    const project = await generate(loadFixture('login'));
    const tsconfig = JSON.parse(contentOf(project, 'tsconfig.json')) as {
      compilerOptions: Record<string, unknown>;
    };
    // The checker's options (typecheck.ts) carry the same flags and the same @/* path.
    expect(tsconfig.compilerOptions).toMatchObject({
      strict: true,
      noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true,
      jsx: 'react-jsx',
      moduleResolution: 'bundler',
      types: ['vite/client'],
      paths: { '@/*': ['./src/*'] },
    });
    const files = sources(project);
    expect(Object.keys(files)).toEqual(
      expect.arrayContaining(['src/routes.tsx', 'src/App.tsx', 'src/main.tsx', 'vite.config.ts']),
    );
    const diagnostics = typecheck(files, { viteClient: true });
    console.log(`project type-check diagnostics: ${diagnostics.length}`);
    expect(formatDiagnostics(diagnostics)).toBe('');
    expect(diagnostics).toHaveLength(0);
  });

  it('the project type-check is not blind: a wrong route element and a missing CSS file fail', async () => {
    const project = await generate(loadFixture('login'));
    const files = sources(project);
    const bad = {
      ...files,
      'src/Bad.tsx': [
        "import { createBrowserRouter } from 'react-router';",
        "import './design/missing.css';",
        "export const r = createBrowserRouter([{ path: 1, element: 'x' }]);",
        '',
      ].join('\n'),
    };
    const text = formatDiagnostics(typecheck(bad, { viteClient: true }));
    expect(text).toContain('src/Bad.tsx(3,');
    expect(text).toContain("Type 'number' is not assignable to type 'string'");
    // vite/client declares *.css, so a missing CSS file is a build error, not a type error.
    expect(text).not.toContain('src/Bad.tsx(2,');
  });

  it('three pages: three routes in page-id order and the files of each page', async () => {
    const project = await generate(threePages());
    const routes = contentOf(project, 'src/routes.tsx');
    const paths = [...routes.matchAll(/\{ path: '([^']+)', element: <(\w+) \/> \}/g)].map(
      (m) => `${m[1]} ${m[2]}`,
    );
    expect(paths).toEqual(['/ Dashboard', '/login Login', '/users UserList']);
    const pages = project.files.filter((f) => f.path.startsWith('src/pages/'));
    expect(pages.map((f) => [f.path, f.kind])).toEqual(
      ['Dashboard', 'Login', 'UserList'].flatMap((name) => [
        [`src/pages/${name}/${name}.module.css`, 'generated'],
        [`src/pages/${name}/${name}.module.css.d.ts`, 'generated'],
        [`src/pages/${name}/${name}.tsx`, 'developer'],
        [`src/pages/${name}/${name}.view.tsx`, 'generated'],
      ]),
    );
    expect(project.files.map((f) => f.path)).toEqual([...project.files.map((f) => f.path)].sort());
    expect(formatDiagnostics(typecheck(sources(project), { viteClient: true }))).toBe('');
  });

  it('copies only the ui-kit components a page uses, plus ui-kit.css', async () => {
    const project = await generate(loadFixture('login'));
    const design = project.files.filter((f) => f.path.startsWith('src/design/components/'));
    expect(design.map((f) => f.path)).toEqual(
      LOGIN_COMPONENTS.map((name) => `src/design/components/${name}.tsx`),
    );
    for (const name of LOGIN_COMPONENTS) {
      const body = contentOf(project, `src/design/components/${name}.tsx`)
        .split('\n')
        .slice(2)
        .join('\n');
      expect(body).toBe(UI_KIT_SOURCES[`components/${name}.tsx`]);
    }
    expect(contentOf(project, 'src/design/ui-kit.css')).toMatch(
      /^\/\* 자동 생성 파일\. 캔버스에서 수정하세요\. \*\/\n\/\* lc-hash: [0-9a-f]{16} \*\/\n/,
    );
    expect(contentOf(project, 'src/design/ui-kit.css').split('\n').slice(2).join('\n')).toBe(
      UI_KIT_CSS,
    );
    expect(project.files.some((f) => f.path.endsWith('/Table.tsx'))).toBe(false);
    expect(contentOf(project, 'src/App.tsx')).toContain("import './design/ui-kit.css';");
  });

  it('a hidden node does not count as a use: its component is not copied', async () => {
    const doc = loadFixture('login');
    const forgot = doc.nodes['n_forgot'] as CanvasDocument['nodes'][string];
    expect(forgot.component).toMatchObject({ name: 'Link' });
    forgot.meta = { ...forgot.meta, hidden: true };
    const project = await generate(doc);
    expect(project.files.some((f) => f.path === 'src/design/components/Link.tsx')).toBe(false);
    expect(project.files.some((f) => f.path === 'src/design/components/Button.tsx')).toBe(true);
  });

  it('aliases a lowercase provider export to an uppercase JSX name, and App.tsx type-checks', async () => {
    const pack = uiKitPack();
    pack.providers = [
      { importPath: '@/vendor/theme', exportName: 'themeProvider', props: { mode: 'dark' } },
    ];
    const registry = createRegistry();
    registry.registerPack(pack);
    const project = await generate(loadFixture('login'), registry);
    const app = contentOf(project, 'src/App.tsx');
    expect(app).toContain("import { themeProvider as ThemeProvider } from '@/vendor/theme';");
    expect(app).toContain("<ThemeProvider mode={'dark'}>");
    expect(app).not.toContain('<themeProvider');
    const vendor = [
      "import type { ReactNode } from 'react';",
      '',
      "export function themeProvider(props: { mode: 'light' | 'dark'; children: ReactNode }) {",
      '  return <div data-mode={props.mode}>{props.children}</div>;',
      '}',
      '',
    ].join('\n');
    const files = { ...sources(project), 'src/vendor/theme.tsx': vendor };
    expect(formatDiagnostics(typecheck(files, { viteClient: true }))).toBe('');
    // The same App with the lowercase tag does not type-check (the check is not blind).
    const lowercase = app
      .replace('themeProvider as ThemeProvider', 'themeProvider')
      .replaceAll('ThemeProvider', 'themeProvider');
    const bad = formatDiagnostics(
      typecheck({ ...files, 'src/App.tsx': lowercase }, { viteClient: true }),
    );
    expect(bad).toContain('src/App.tsx(');
  });

  it('names the node whose ui-kit component has no source in a pack without one', async () => {
    const registry = createRegistry();
    const withoutSource = uiKitPack();
    delete withoutSource.source;
    registry.registerPack(withoutSource);
    const error: unknown = await generate(loadFixture('login'), registry).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CodegenError);
    expect((error as CodegenError).code).toBe('PACK_SOURCE_MISSING');
    expect((error as CodegenError).nodeId).toBe('n_title');
  });

  it('is deterministic, and a second plan over the first result changes nothing', async () => {
    const doc = loadFixture('login');
    const first = await generate(doc);
    const second = await generate(loadFixture('login'));
    expect(second).toEqual(first);
    const empty = await planProjectWrite(first, () => undefined);
    expect(empty.writes).toHaveLength(first.files.length);
    const disk = new Map(empty.writes.map((f) => [f.path, f.content]));
    const again = await planProjectWrite(second, (path) => disk.get(path));
    expect(again.writes).toEqual([]);
    expect(again.conflicts).toEqual([]);
    expect(again.notes).toEqual([]);
    expect(again.skipped).toEqual(
      first.files.filter((f) => f.kind === 'developer').map((f) => f.path),
    );
    expect(again.unchanged).toEqual(
      first.files.filter((f) => f.kind !== 'developer').map((f) => f.path),
    );
    expect(again.unchanged).toContain('package.json');
  });
});
