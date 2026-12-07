import type { CanvasDocument } from '@linkly/ir';
import type { ComponentPack, ProviderSpec, Registry } from '@linkly/registry';
import { BASE_CSS, StyleError, tokensToCss } from '@linkly/style';
import { freeName, viteReactAdapter, type FrameworkAdapter, type PageEntry } from './adapter';
import { CodegenError } from './errors';
import {
  buildComponents,
  buildPage,
  type GeneratedFile,
  type LocalUse,
  type PackUse,
} from './generate';
import { commentStyleFor, withHeader } from './header';
import { byCodeUnit, pageComponentName } from './names';
import { BASE_DEPENDENCIES, BASE_DEV_DEPENDENCIES, packageJsonSource } from './package-json';
import { formatTsx } from './print';

export interface GeneratedProject {
  /** Every file of the project, sorted by path. */
  files: GeneratedFile[];
}

export interface GenerateProjectOptions {
  registry: Pick<Registry, 'get' | 'packs'>;
  /** Default: viteReactAdapter. */
  adapter?: FrameworkAdapter;
}

/** Where copied pack sources go, and the importPath prefix that points there. */
const DESIGN_DIR = 'src/design/';
const DESIGN_IMPORT = '@/design/';
/** `/`, or `/`-led segments of URL-safe characters or `:param`s, with no trailing `/`. */
const ROUTE = /^(?:\/|(?:\/(?:[A-Za-z0-9._~-]+|:[A-Za-z][A-Za-z0-9]*))+)$/;
/** A segment of dots only: browsers resolve `/.` and `/..`, so the page could not be reached. */
const DOT_SEGMENT = /\/\.+(?=\/|$)/;

/**
 * What two routes match the same URLs under: React Router compares paths
 * case-insensitively by default, and `:a` and `:b` match the same segment.
 */
const routeKey = (route: string): string => route.toLowerCase().replace(/\/:[a-z0-9]+/g, '/:');

const NO_PAGES_TEXT = '페이지가 없습니다. 캔버스에서 페이지를 추가하세요.';

const INDEX_HTML = `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Linkly App</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;

const MAIN_TSX = `import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';

const root = document.getElementById('root');
if (root === null) throw new Error('index.html에 #root 요소가 없습니다.');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
`;

const VITE_CONFIG = `import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': '/src' } },
});
`;

const TSCONFIG = `${JSON.stringify(
  {
    compilerOptions: {
      target: 'ES2022',
      lib: ['ES2023', 'DOM', 'DOM.Iterable'],
      module: 'ESNext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
      strict: true,
      noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true,
      verbatimModuleSyntax: true,
      isolatedModules: true,
      noEmit: true,
      skipLibCheck: true,
      types: ['vite/client'],
      paths: { '@/*': ['./src/*'] },
    },
    include: ['src'],
  },
  null,
  2,
)}\n`;

const generated = async (path: string, body: string): Promise<GeneratedFile> => ({
  path,
  content: await withHeader(body, commentStyleFor(path)),
  kind: 'generated',
});

/** Pages sorted by id with their component names; throws on a name or route two pages share, or a bad route. */
function pageEntries(doc: CanvasDocument): PageEntry[] {
  const entries = Object.entries(doc.pages)
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([pageId, page], index) => ({
      pageId,
      name: pageComponentName(page.name, index + 1),
      route: page.route,
    }));
  const byName = new Map<string, string>();
  const byRoute = new Map<string, { pageId: string; route: string }>();
  for (const { pageId, name, route } of entries) {
    const sameName = byName.get(name);
    if (sameName !== undefined) {
      throw new CodegenError(
        'PAGE_NAME_COLLISION',
        `pages ${sameName} and ${pageId} both become the component ${name}; rename one`,
      );
    }
    byName.set(name, pageId);
    if (!ROUTE.test(route) || DOT_SEGMENT.test(route)) {
      throw new CodegenError(
        'INVALID_ROUTE',
        `page ${pageId} has route ${JSON.stringify(route)}: use / or /segment/:param with no trailing /`,
      );
    }
    const key = routeKey(route);
    const same = byRoute.get(key);
    if (same !== undefined) {
      throw new CodegenError(
        'DUPLICATE_ROUTE',
        `pages ${same.pageId} (${JSON.stringify(same.route)}) and ${pageId} (${JSON.stringify(route)}) match the same URLs`,
      );
    }
    byRoute.set(key, { pageId, route });
  }
  return entries;
}

/** The used packs in registration order, each with its first use. */
function usedPacks(registry: GenerateProjectOptions['registry'], uses: PackUse[]) {
  const first = new Map<string, PackUse>();
  for (const use of uses) if (!first.has(use.pack)) first.set(use.pack, use);
  return registry
    .packs()
    .filter((pack) => first.has(pack.id))
    .map((pack) => ({ pack, use: first.get(pack.id) as PackUse }));
}

/** The base dependencies, then each used pack's, which may not disagree with another pack's. */
function dependenciesOf(packs: readonly ComponentPack[]): Record<string, string> {
  const out: Record<string, string> = { ...BASE_DEPENDENCIES };
  const owner = new Map<string, string>();
  for (const pack of packs) {
    for (const [name, version] of Object.entries(pack.dependencies)) {
      // The generator pins its own dependencies; a pack's range for them is not used.
      if (Object.hasOwn(BASE_DEPENDENCIES, name) || Object.hasOwn(BASE_DEV_DEPENDENCIES, name)) {
        continue;
      }
      const other = owner.get(name);
      if (other !== undefined && out[name] !== version) {
        throw new CodegenError(
          'DEPENDENCY_CONFLICT',
          `packs ${other} and ${pack.id} need ${name} at ${out[name]} and ${version}`,
        );
      }
      out[name] = version;
      owner.set(name, pack.id);
    }
  }
  return out;
}

/** `src/design/<path>` for each used component's source and each used pack's globalCss. */
function packSourcePaths(
  packs: { pack: ComponentPack }[],
  uses: PackUse[],
): { pack: ComponentPack; path: string }[] {
  const out: { pack: ComponentPack; path: string }[] = [];
  const byId = new Map(packs.map(({ pack }) => [pack.id, pack]));
  for (const use of uses) {
    const { importPath, name } = use.manifest;
    if (!importPath.startsWith(DESIGN_IMPORT)) continue;
    const pack = byId.get(use.pack) as ComponentPack;
    const path = `${importPath.slice(DESIGN_IMPORT.length)}.tsx`;
    if (pack.source === undefined || !Object.hasOwn(pack.source.files, path)) {
      throw new CodegenError(
        'PACK_SOURCE_MISSING',
        `node ${use.nodeId} uses ${use.pack}/${name} from ${importPath}, but the pack has no source file ${path}`,
        use.nodeId,
      );
    }
    out.push({ pack, path });
  }
  for (const { pack } of packs) {
    for (const path of pack.source?.globalCss ?? []) out.push({ pack, path });
  }
  return out;
}

/** A JSON value as a JS expression; throws when `value` is not plain JSON data. */
function jsonExpression(value: unknown, where: string, seen = new Set<object>()): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (typeof value === 'object' && !seen.has(value)) {
    const proto: unknown = Object.getPrototypeOf(value);
    if (Array.isArray(value) || proto === Object.prototype || proto === null) {
      seen.add(value);
      const text = Array.isArray(value)
        ? `[${value.map((item, i) => jsonExpression(item, `${where}.${i}`, seen)).join(', ')}]`
        : `{ ${Object.entries(value)
            .map(
              ([key, item]) =>
                `${JSON.stringify(key)}: ${jsonExpression(item, `${where}.${key}`, seen)}`,
            )
            .join(', ')} }`;
      seen.delete(value);
      return text;
    }
  }
  const kind = typeof value === 'number' ? String(value) : typeof value;
  throw new CodegenError('INVALID_PROVIDER_PROPS', `${where} is ${kind}, not JSON data`);
}

/** `src/App.tsx`: the global CSS, the providers (outermost first) and the router or the no-pages notice. */
async function appSource(
  globalCss: string[],
  providers: { pack: string; spec: ProviderSpec }[],
  hasPages: boolean,
): Promise<string> {
  const taken = new Set(['App', ...(hasPages ? ['RouterProvider', 'router'] : [])]);
  const locals = new Map<string, string>();
  const byPath = new Map<string, Map<string, string>>();
  for (const { spec } of providers) {
    const key = `${spec.importPath}\u0000${spec.exportName}`;
    if (locals.has(key)) continue;
    // JSX reads a lowercase tag as an HTML element, so the local name starts uppercase.
    const local = freeName(
      spec.exportName.charAt(0).toUpperCase() + spec.exportName.slice(1),
      taken,
    );
    taken.add(local);
    locals.set(key, local);
    const names = byPath.get(spec.importPath) ?? new Map<string, string>();
    names.set(spec.exportName, local);
    byPath.set(spec.importPath, names);
  }
  const providerImports = [...byPath]
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([path, names]) => {
      const specifiers = [...names]
        .sort(([a], [b]) => byCodeUnit(a, b))
        .map(([exportName, local]) => (local === exportName ? local : `${exportName} as ${local}`));
      return `import { ${specifiers.join(', ')} } from ${JSON.stringify(path)};`;
    });

  let body = hasPages
    ? '<RouterProvider router={router} />'
    : `<main><p>${NO_PAGES_TEXT}</p></main>`;
  for (const { pack, spec } of [...providers].reverse()) {
    const local = locals.get(`${spec.importPath}\u0000${spec.exportName}`) as string;
    const attrs = Object.entries(spec.props ?? {}).map(([name, value]) => {
      const where = `pack ${pack} provider ${spec.exportName} prop ${name}`;
      if (name === 'children') {
        throw new CodegenError(
          'INVALID_PROVIDER_PROPS',
          `${where}: children is where the app goes`,
        );
      }
      return ` ${name}={${jsonExpression(value, where)}}`;
    });
    body = `<${local}${attrs.join('')}>${body}</${local}>`;
  }
  const source = [
    ...globalCss.map((path) => `import ${JSON.stringify(path)};`),
    ...(hasPages ? ["import { RouterProvider } from 'react-router/dom';"] : []),
    ...providerImports,
    ...(hasPages ? ["import { router } from './routes';"] : []),
    '',
    'export function App() {',
    `  return (${body});`,
    '}',
    '',
  ].join('\n');
  return formatTsx(source, 'App.tsx');
}

/**
 * The whole document as a Vite + React project: every page (see
 * generatePage; a local component's files once, however many pages use
 * it), `src/design/tokens.css` and `base.css`, the sources of the
 * pack components the pages use and their packs' global CSS, `src/routes.tsx`
 * (from the adapter), `src/App.tsx`, the developer files `index.html`,
 * `src/main.tsx`, `vite.config.ts` and `tsconfig.json`, and `package.json`.
 * Expects a document that passes `parseDocument`. The same document and
 * registry always give the same bytes.
 */
export async function generateProject(
  doc: CanvasDocument,
  { registry, adapter = viteReactAdapter }: GenerateProjectOptions,
): Promise<GeneratedProject> {
  const entries = pageEntries(doc);
  const files: GeneratedFile[] = [];
  const uses: PackUse[] = [];
  const locals: LocalUse[] = [];
  for (const { pageId } of entries) {
    const built = await buildPage(doc, pageId, { registry });
    files.push(...built.page.files);
    uses.push(...built.packUses);
    locals.push(...built.locals);
  }
  // Once for the whole project, however many pages use a component.
  const components = await buildComponents(doc, locals, { registry });
  files.push(...components.files);
  uses.push(...components.packUses);

  let tokens: string;
  try {
    tokens = tokensToCss(doc.tokens);
  } catch (error) {
    if (error instanceof StyleError)
      throw new CodegenError('STYLE_ERROR', error.message, undefined, error);
    throw error;
  }
  files.push(await generated(`${DESIGN_DIR}tokens.css`, tokens === '' ? '' : `${tokens}\n`));
  files.push(await generated(`${DESIGN_DIR}base.css`, BASE_CSS));

  const packs = usedPacks(registry, uses);
  // Keyed by the lowercased path: case-insensitive file systems and zips hold one of the two.
  const copied = new Map<string, { pack: string; path: string }>();
  for (const { pack, path } of packSourcePaths(packs, uses)) {
    const owner = copied.get(path.toLowerCase());
    if (owner?.pack === pack.id && owner.path === path) continue;
    if (owner !== undefined) {
      throw new CodegenError(
        'PACK_SOURCE_CONFLICT',
        `packs ${owner.pack} and ${pack.id} have the source files ${owner.path} and ${path}`,
      );
    }
    copied.set(path.toLowerCase(), { pack: pack.id, path });
    files.push(await generated(`${DESIGN_DIR}${path}`, pack.source?.files[path] as string));
  }

  files.push(await adapter.emitRoutes(entries));
  const globalCss = packs.flatMap(({ pack }) => pack.source?.globalCss ?? []);
  const providers = packs.flatMap(({ pack }) =>
    (pack.providers ?? []).map((spec) => ({ pack: pack.id, spec })),
  );
  files.push(
    await generated(
      'src/App.tsx',
      await appSource(
        [
          './design/base.css',
          './design/tokens.css',
          ...globalCss.map((path) => `./design/${path}`),
        ],
        providers,
        entries.length > 0,
      ),
    ),
  );
  files.push(
    { path: 'index.html', content: INDEX_HTML, kind: 'developer' },
    { path: 'src/main.tsx', content: await formatTsx(MAIN_TSX, 'main.tsx'), kind: 'developer' },
    {
      path: 'vite.config.ts',
      content: await formatTsx(VITE_CONFIG, 'vite.config.ts'),
      kind: 'developer',
    },
    { path: 'tsconfig.json', content: TSCONFIG, kind: 'developer' },
    {
      path: 'package.json',
      content: packageJsonSource(dependenciesOf(packs.map(({ pack }) => pack))),
      kind: 'merged',
    },
  );

  // Compared lowercased, and a file may not share its path with another file's folder.
  const seen = new Map<string, string>();
  for (const { path } of files) {
    const same = seen.get(path.toLowerCase());
    if (same !== undefined) {
      throw new CodegenError(
        'PACK_SOURCE_CONFLICT',
        same === path
          ? `two generated files have the path ${path}`
          : `the generated files ${same} and ${path} differ only in case`,
      );
    }
    seen.set(path.toLowerCase(), path);
  }
  for (const [folded, path] of seen) {
    const inside = [...seen].find(([other]) => other.startsWith(`${folded}/`));
    if (inside !== undefined) {
      throw new CodegenError(
        'PACK_SOURCE_CONFLICT',
        `the generated file ${path} is also the folder of ${inside[1]}`,
      );
    }
  }
  return { files: files.sort((a, b) => byCodeUnit(a.path, b.path)) };
}
