import type { GeneratedFile } from './generate';
import { commentStyleFor, withHeader } from './header';
import { formatTsx } from './print';

/** One page as the router sees it. `name` is its component (the developer file `<Name>.tsx`). */
export interface PageEntry {
  pageId: string;
  name: string;
  route: string;
}

/**
 * How a framework wires pages into an app. Only exporting is here; reading an
 * existing repo (detect, routes, the dev-server plugin) comes in M6.
 */
export interface FrameworkAdapter {
  id: string;
  /**
   * The routes file, a generated file under its lc-hash header. Gets checked
   * entries in the order they appear in the project; zero entries is allowed.
   */
  emitRoutes(pages: PageEntry[]): Promise<GeneratedFile>;
}

/** `name`, or `name2`, `name3`, … when `taken` has it. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  let n = 2;
  while (taken.has(`${name}${n}`)) n++;
  return `${name}${n}`;
}

/**
 * Vite + React Router (`react-router` 8): `src/routes.tsx` exports `routes`
 * (one `{ path, element }` per page, each page's developer component) and
 * `router` from `createBrowserRouter`.
 */
export const viteReactAdapter: FrameworkAdapter = {
  id: 'vite-react',
  async emitRoutes(pages) {
    const path = 'src/routes.tsx';
    // A page may be called RouteObject; its import keeps the name, the type gets another.
    const routeObject = freeName('RouteObject', new Set(pages.map((page) => page.name)));
    const typeImport =
      routeObject === 'RouteObject' ? 'RouteObject' : `RouteObject as ${routeObject}`;
    const source = [
      `import { createBrowserRouter, type ${typeImport} } from 'react-router';`,
      ...pages.map(({ name }) => `import { ${name} } from './pages/${name}/${name}';`),
      '',
      `export const routes: ${routeObject}[] = [`,
      ...pages.map(
        ({ name, route }) => `  { path: ${JSON.stringify(route)}, element: <${name} /> },`,
      ),
      '];',
      '',
      'export const router = createBrowserRouter(routes);',
      '',
    ].join('\n');
    return {
      path,
      content: await withHeader(await formatTsx(source, 'routes.tsx'), commentStyleFor(path)),
      kind: 'generated',
    };
  },
};
