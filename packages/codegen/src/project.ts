import { BUILTIN_PACK_ID, type CanvasDocument, type PackRef } from '@linkly/ir';
import {
  buildTheme,
  packCssVars,
  RegistryError,
  type ComponentPack,
  type ProviderSpec,
  type Registry,
  type ThemeSpec,
} from '@linkly/registry';
import { BASE_CSS, StyleError, tokensToCss } from '@linkly/style';
import ts from 'typescript';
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

/** Where the design files (tokens, base CSS, theme) go. */
const DESIGN_DIR = 'src/design/';
const THEME_PATH = `${DESIGN_DIR}theme.ts`;
/** The used packs' CSS variables with the token values (packCssVars). */
const PACK_VARS_PATH = `${DESIGN_DIR}pack-vars.css`;
/** The importPath prefix that points into the project's `src/` (vite alias and tsconfig paths). */
const SOURCE_IMPORT = '@/';
const PACKS_JSON = 'linkly.packs.json';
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

/** Packs built into the generator and the canvas (ui-kit): never pinned in `doc.packs`. */
export const BUILTIN_PACK_IDS: ReadonlySet<string> = new Set([BUILTIN_PACK_ID]);

/**
 * Throws PACK_NOT_PINNED for the first used pack, other than a built-in one,
 * that the document does not pin or pins at a version other than the
 * registered one. Packs no node uses are not checked.
 */
function checkPinned(
  doc: CanvasDocument,
  packs: readonly { pack: ComponentPack; use: PackUse }[],
): void {
  for (const { pack, use } of packs) {
    if (BUILTIN_PACK_IDS.has(pack.id)) continue;
    const ref =
      doc.packs !== undefined && Object.hasOwn(doc.packs, pack.id) ? doc.packs[pack.id] : undefined;
    const reason =
      ref === undefined
        ? 'not pinned'
        : ref.version !== pack.version
          ? `pinned ${ref.version} but registered ${pack.version}`
          : undefined;
    if (reason !== undefined) {
      throw new CodegenError(
        'PACK_NOT_PINNED',
        `node ${use.nodeId} uses pack ${pack.id}: ${reason}`,
        use.nodeId,
      );
    }
  }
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

/**
 * The pack file `@/<p>` names: `src/<p>.tsx`, `src/<p>.ts`, `src/<p>/index.tsx`,
 * then `src/<p>/index.ts`, in the importer's order.
 */
function findSource(
  pack: ComponentPack,
  importPath: string,
): { path: string | undefined; candidates: string[] } {
  const base = `src/${importPath.slice(SOURCE_IMPORT.length)}`;
  const candidates = [`${base}.tsx`, `${base}.ts`, `${base}/index.tsx`, `${base}/index.ts`];
  // An import may name the file itself (`@/styles/x.css`).
  if (/\.[a-z]+$/i.test(base)) candidates.unshift(base);
  const files = pack.source?.files ?? {};
  return { path: candidates.find((candidate) => Object.hasOwn(files, candidate)), candidates };
}

/** The `@/…` modules a script imports or re-exports, in source order; none for other files. */
const sourceImportsOf = (path: string, text: string): string[] =>
  /\.[cm]?[jt]sx?$/.test(path)
    ? ts
        .preProcessFile(text, true, true)
        .importedFiles.map(({ fileName }) => fileName)
        .filter((fileName) => fileName.startsWith(SOURCE_IMPORT))
    : [];

/**
 * The source file keys (paths from the project root) to copy, each once: for
 * each used component whose importPath is `@/<p>`, its file (findSource; an
 * npm importPath has none to copy); then each used pack's `always` and
 * `globalCss`. Each file is followed by the pack's files it imports from
 * `@/…`, and theirs.
 */
function packSourcePaths(
  packs: { pack: ComponentPack }[],
  uses: PackUse[],
): { pack: ComponentPack; path: string }[] {
  const out: { pack: ComponentPack; path: string }[] = [];
  const seen = new Set<string>();
  const add = (pack: ComponentPack, path: string, nodeId?: string): void => {
    const key = `${pack.id}\u0000${path}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ pack, path });
    for (const importPath of sourceImportsOf(path, pack.source?.files[path] ?? '')) {
      const found = findSource(pack, importPath);
      if (found.path === undefined) {
        throw new CodegenError(
          'PACK_SOURCE_MISSING',
          `${path} of pack ${pack.id} imports ${importPath}, but the pack has none of the source files ${found.candidates.join(', ')}`,
          nodeId,
        );
      }
      add(pack, found.path, nodeId);
    }
  };
  const byId = new Map(packs.map(({ pack }) => [pack.id, pack]));
  for (const use of uses) {
    const { importPath, name } = use.manifest;
    if (!importPath.startsWith(SOURCE_IMPORT)) continue;
    const pack = byId.get(use.pack) as ComponentPack;
    const { path, candidates } = findSource(pack, importPath);
    if (path === undefined) {
      throw new CodegenError(
        'PACK_SOURCE_MISSING',
        `node ${use.nodeId} uses ${use.pack}/${name} from ${importPath}, but the pack has none of the source files ${candidates.join(', ')}`,
        use.nodeId,
      );
    }
    add(pack, path, use.nodeId);
  }
  for (const { pack } of packs) {
    for (const path of pack.source?.always ?? []) add(pack, path);
    for (const path of pack.source?.globalCss ?? []) add(pack, path);
  }
  return out;
}

/** A pack id as the start of a JS identifier: `@mui/material` → `muiMaterial`. */
function packIdentifier(id: string): string {
  const words = id.split(/[^A-Za-z0-9]+/).filter((word) => word !== '');
  const name = words
    .map((word, index) =>
      index === 0
        ? word.charAt(0).toLowerCase() + word.slice(1)
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join('');
  return /^[A-Za-z]/.test(name) ? name : `pack${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

/**
 * `src/design/theme.ts` for the used packs that have a theme, and each such
 * pack's export name (`theme` when there is one, else `<pack>Theme`), or
 * undefined when no used pack has a theme.
 */
async function themeFile(
  packs: readonly ComponentPack[],
  tokens: CanvasDocument['tokens'],
): Promise<{ file: GeneratedFile; names: Map<string, string> } | undefined> {
  const themed = packs.filter(
    (pack): pack is ComponentPack & { theme: ThemeSpec } => pack.theme !== undefined,
  );
  if (themed.length === 0) return undefined;
  const taken = new Set<string>();
  const names = new Map<string, string>();
  for (const pack of themed) {
    const name = themed.length === 1 ? 'theme' : freeName(`${packIdentifier(pack.id)}Theme`, taken);
    taken.add(name);
    names.set(pack.id, name);
  }
  // Factory imports: one local name per import path and export, clear of the theme names.
  const locals = new Map<string, string>();
  const byPath = new Map<string, Map<string, string>>();
  for (const { theme } of themed) {
    if (theme.factory === undefined) continue;
    const { importPath, exportName } = theme.factory;
    const key = `${importPath}\u0000${exportName}`;
    if (locals.has(key)) continue;
    const local = freeName(exportName, taken);
    taken.add(local);
    locals.set(key, local);
    const imported = byPath.get(importPath) ?? new Map<string, string>();
    imported.set(exportName, local);
    byPath.set(importPath, imported);
  }
  const imports = [...byPath]
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([path, imported]) => {
      const specifiers = [...imported]
        .sort(([a], [b]) => byCodeUnit(a, b))
        .map(([exportName, local]) => (local === exportName ? local : `${exportName} as ${local}`));
      return `import { ${specifiers.join(', ')} } from ${JSON.stringify(path)};`;
    });
  const exports = themed.map(({ id, theme }) => {
    let value: Record<string, unknown>;
    try {
      value = buildTheme(theme, tokens);
    } catch (error) {
      if (error instanceof RegistryError) {
        throw new CodegenError(
          'INVALID_THEME_TOKEN',
          `pack ${id}: ${error.message}`,
          undefined,
          error,
        );
      }
      throw error;
    }
    const json = JSON.stringify(value);
    const factory =
      theme.factory && locals.get(`${theme.factory.importPath}\u0000${theme.factory.exportName}`);
    return `export const ${names.get(id) as string} = ${factory ? `${factory}(${json})` : json};`;
  });
  const source = [...imports, ...(imports.length > 0 ? [''] : []), ...exports, ''].join('\n');
  return {
    file: await generated(THEME_PATH, await formatTsx(source, 'theme.ts')),
    names,
  };
}

/** `linkly.packs.json`: the pinned packs by id in code-unit order, 2-space indent, final newline. */
function packsJsonSource(packs: NonNullable<CanvasDocument['packs']>): string {
  const sorted = Object.keys(packs)
    .sort(byCodeUnit)
    .map((id) => {
      const { version, adapter, sha256, cssSha256 } = packs[id] as PackRef;
      return [id, { version, adapter, sha256, ...(cssSha256 !== undefined && { cssSha256 }) }];
    });
  return `${JSON.stringify({ packs: Object.fromEntries(sorted) }, null, 2)}\n`;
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

/**
 * `src/App.tsx`: the global CSS, the providers (outermost first; one with a
 * `themeProp` gets its pack's export of `./design/theme`, named in `themes`)
 * and the router or the no-pages notice.
 */
async function appSource(
  globalCss: string[],
  providers: { pack: string; spec: ProviderSpec }[],
  hasPages: boolean,
  themes: ReadonlyMap<string, string>,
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
  // Export of ./design/theme → its local name here.
  const themeLocals = new Map<string, string>();
  for (const { pack, spec } of providers) {
    if (spec.themeProp === undefined) continue;
    const exported = themes.get(pack);
    if (exported === undefined) {
      throw new CodegenError(
        'INVALID_PROVIDER_PROPS',
        `pack ${pack} provider ${spec.exportName} takes the theme in ${spec.themeProp}, but the pack has no theme`,
      );
    }
    if (themeLocals.has(exported)) continue;
    const local = freeName(exported, taken);
    taken.add(local);
    themeLocals.set(exported, local);
  }
  const themeImport =
    themeLocals.size === 0
      ? []
      : [
          `import { ${[...themeLocals]
            .sort(([a], [b]) => byCodeUnit(a, b))
            .map(([exported, local]) => (local === exported ? local : `${exported} as ${local}`))
            .join(', ')} } from './design/theme';`,
        ];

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
    if (spec.themeProp !== undefined) {
      const themeLocal = themeLocals.get(themes.get(pack) as string) as string;
      attrs.push(` ${spec.themeProp}={${themeLocal}}`);
    }
    body = `<${local}${attrs.join('')}>${body}</${local}>`;
  }
  const source = [
    ...globalCss.map((path) => `import ${JSON.stringify(path)};`),
    ...(hasPages ? ["import { RouterProvider } from 'react-router/dom';"] : []),
    ...providerImports,
    ...themeImport,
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
 * pack components the pages use, the pack files those import, and their
 * packs' `always` files and global CSS, `src/design/theme.ts` (when a used
 * pack has a theme), `src/design/pack-vars.css` (when a token sets a used
 * pack's CSS variable),
 * `linkly.packs.json` (when the document pins packs), `src/routes.tsx`
 * (from the adapter), `src/App.tsx`, the developer files `index.html`,
 * `src/main.tsx`, `vite.config.ts` and `tsconfig.json`, and `package.json`.
 * Expects a document that passes `parseDocument`; throws PACK_NOT_PINNED
 * when a used pack other than ui-kit is not pinned at its registered
 * version. The same document and registry always give the same bytes.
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
  checkPinned(doc, packs);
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
    const content = pack.source?.files[path] as string;
    // JSON takes no header comment: a pack's components.json is the developer's once written.
    files.push(
      path.endsWith('.json')
        ? { path, content, kind: 'developer' }
        : await generated(path, content),
    );
  }

  const theme = await themeFile(
    packs.map(({ pack }) => pack),
    doc.tokens,
  );
  if (theme !== undefined) files.push(theme.file);
  if (doc.packs !== undefined && Object.keys(doc.packs).length > 0) {
    files.push({ path: PACKS_JSON, content: packsJsonSource(doc.packs), kind: 'replaced' });
  }

  const packVars = packs.map(({ pack }) => packCssVars(pack, doc.tokens)).join('');
  if (packVars !== '') files.push(await generated(PACK_VARS_PATH, packVars));

  files.push(await adapter.emitRoutes(entries));
  // globalCss keys are .css files, which only src/ holds: imported from src/App.tsx.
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
          ...[...globalCss, ...(packVars === '' ? [] : [PACK_VARS_PATH])].map(
            (path) => `./${path.slice('src/'.length)}`,
          ),
        ],
        providers,
        entries.length > 0,
        theme?.names ?? new Map(),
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
