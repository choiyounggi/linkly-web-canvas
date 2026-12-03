// Shared fixtures for this package's tests. Not exported from index.ts.
import type { CanvasDocument, CanvasNode, Layout } from '@linkly/ir';
import {
  createRegistry,
  defineComponent,
  type ComponentManifest,
  type Registry,
} from '@linkly/registry';

export const STACK: Extract<Layout, { mode: 'stack' }> = {
  mode: 'stack',
  direction: 'column',
  gap: 0,
  align: 'stretch',
  justify: 'start',
  wrap: false,
};

/** A frame with only the required fields; `extra` overrides any of them. */
export const node = (id: string, extra: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  kind: 'frame',
  props: {},
  layout: STACK,
  style: {},
  children: [],
  ...extra,
});

export const text = (id: string, value: string, extra: Partial<CanvasNode> = {}): CanvasNode =>
  node(id, { kind: 'text', text: value, layout: { mode: 'none' }, ...extra });

export const pack = (
  id: string,
  name: string,
  extra: Partial<CanvasNode> = {},
  packId = 'test-pack',
): CanvasNode =>
  node(id, {
    kind: 'instance',
    component: { source: 'pack', pack: packId, name },
    layout: { mode: 'none' },
    ...extra,
  });

/**
 * One page `p1` named `name` whose root `root` holds `children`; `nodes`
 * are the rest of the tree.
 */
export function pageDoc(
  children: string[],
  nodes: CanvasNode[],
  extra: Partial<CanvasDocument> & { name?: string; root?: Partial<CanvasNode> } = {},
): CanvasDocument {
  const { name = 'Home', root = {}, ...rest } = extra;
  return {
    schemaVersion: 1,
    pages: { p1: { id: 'p1', name, route: '/', root: 'root' } },
    nodes: Object.fromEntries(
      [node('root', { children, ...root }), ...nodes].map((n) => [n.id, n]),
    ),
    components: {},
    tokens: {},
    ...rest,
  };
}

const manifest = (overrides: Partial<ComponentManifest> & { name: string }): ComponentManifest => ({
  category: '기본',
  importPath: `@/design/components/${overrides.name}`,
  props: {},
  style: { target: 'className' },
  defaultSize: { width: 'hug', height: 'hug' },
  canHaveChildren: false,
  ...overrides,
});

/** A stand-in component; codegen never calls it. */
const fake = (name: string) => ({ displayName: name });

/**
 * `test-pack`: Button (text/enum/boolean/number props, onClick), Card
 * (children), Chart (data props, `style` target), Grid (exportName
 * DataGrid, `wrapper` target), Badge (lowercase exportName `badge`).
 */
export function testRegistry(
  extraPacks: { id: string; manifests: ComponentManifest[] }[] = [],
): Registry {
  const registry = createRegistry();
  registry.registerPack({
    id: 'test-pack',
    version: '1.0.0',
    dependencies: {},
    components: [
      manifest({
        name: 'Button',
        props: {
          label: { type: 'text' },
          variant: { type: 'enum', options: ['primary', 'ghost'] },
          disabled: { type: 'boolean' },
          count: { type: 'number' },
          className: { type: 'text' },
          onClick: { type: 'event', signature: '() => void' },
        },
      }),
      manifest({ name: 'Card', canHaveChildren: true, props: { title: { type: 'text' } } }),
      manifest({
        name: 'Chart',
        style: { target: 'style' },
        props: {
          series: { type: 'data', shape: 'array' },
          options: { type: 'data', shape: 'object' },
        },
      }),
      manifest({
        name: 'Grid',
        exportName: 'DataGrid',
        importPath: '@/design/components/Grid',
        style: { target: 'wrapper' },
      }),
      manifest({ name: 'Badge', exportName: 'badge' }),
    ].map((m) => defineComponent(fake(m.name), m)),
  });
  for (const extra of extraPacks) {
    registry.registerPack({
      id: extra.id,
      version: '1.0.0',
      dependencies: {},
      components: extra.manifests.map((m) => defineComponent(fake(m.name), manifest(m))),
    });
  }
  return registry;
}

export { manifest };
