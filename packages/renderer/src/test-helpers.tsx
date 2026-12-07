import {
  applyOps,
  type CanvasDocument,
  type CanvasNode,
  type ComponentDef,
  type Layout,
  type Op,
} from '@linkly/ir';
import {
  createRegistry,
  defineComponent,
  type ComponentManifest,
  type ComponentPack,
  type Registry,
} from '@linkly/registry';
import { act, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { CanvasRenderer, createDocumentSource, type CanvasRendererProps } from './index';

export const STACK: Layout = {
  mode: 'stack',
  direction: 'column',
  gap: 0,
  align: 'stretch',
  justify: 'start',
  wrap: false,
};

/** A node; frames get a stack layout, everything else layout none. */
export const node = (id: string, overrides: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  kind: 'frame',
  props: {},
  layout: overrides.kind === undefined || overrides.kind === 'frame' ? STACK : { mode: 'none' },
  style: {},
  children: [],
  ...overrides,
});

/** A document whose single page root is `nodes[0]`. */
export const documentOf = (
  nodes: CanvasNode[],
  extra: { tokens?: CanvasDocument['tokens']; components?: Record<string, ComponentDef> } = {},
): CanvasDocument => ({
  schemaVersion: 1,
  pages:
    nodes[0] === undefined
      ? {}
      : { home: { id: 'home', name: 'Home', route: '/', root: nodes[0].id } },
  nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  components: extra.components ?? {},
  tokens: extra.tokens ?? {},
});

type AnyProps = Record<string, unknown> & { className?: string; children?: ReactNode };

const OWN_EXCLUDED = new Set(['className', 'children', 'data-lc-id']);
const ownProps = (props: AnyProps) =>
  Object.fromEntries(Object.entries(props).filter(([key]) => !OWN_EXCLUDED.has(key)));

/** Shows every prop it got (except className, data-lc-id, children) as JSON. */
export const Probe = (props: AnyProps) => (
  <output
    className={props.className}
    data-lc-id={props['data-lc-id'] as string | undefined}
    data-props={JSON.stringify(ownProps(props))}
  >
    {props.children}
  </output>
);

export const Box = (props: AnyProps) => (
  <section className={props.className} data-lc-id={props['data-lc-id'] as string | undefined}>
    {props.children}
  </section>
);

export const Field = (props: AnyProps) => (
  <input
    className={props.className}
    data-lc-id={props['data-lc-id'] as string | undefined}
    defaultValue={props['defaultValue'] as string | undefined}
  />
);

/** Throws while `fail` is truthy, so a number token (1 or 0) can switch it. */
export const Boom = (props: AnyProps) => {
  if (props['fail']) throw new Error(String(props['message'] ?? 'kaboom'));
  return (
    <b className={props.className} data-lc-id={props['data-lc-id'] as string}>
      ok
    </b>
  );
};

/** Records whether it received className; the renderer must wrap it instead. */
export const Wrapped = (props: AnyProps) => (
  <span data-wrapped="" data-has-class={String(props.className !== undefined)}>
    {props.children}
  </span>
);

const manifest = (name: string, overrides: Partial<ComponentManifest> = {}): ComponentManifest => ({
  name,
  category: '기본',
  importPath: `@/components/${name}`,
  props: {},
  style: { target: 'className' },
  defaultSize: { width: 'hug', height: 32 },
  canHaveChildren: false,
  ...overrides,
});

/** The fake pack `test`: Probe, Box, Field, Boom, Wrapped. */
export const testPack = (): ComponentPack => ({
  id: 'test',
  version: '1.0.0',
  dependencies: {},
  components: [
    defineComponent(
      Probe,
      manifest('Probe', {
        props: {
          label: { type: 'text' },
          size: { type: 'number' },
          gap: { type: 'number' },
          ratio: { type: 'number' },
          missing: { type: 'text' },
          user: { type: 'data', shape: 'object' },
          onPress: { type: 'event', signature: '() => void' },
        },
      }),
    ),
    defineComponent(Box, manifest('Box', { canHaveChildren: true })),
    defineComponent(Field, manifest('Field', { props: { defaultValue: { type: 'text' } } })),
    defineComponent(
      Boom,
      manifest('Boom', { props: { fail: { type: 'boolean' }, message: { type: 'text' } } }),
    ),
    defineComponent(
      Wrapped,
      manifest('Wrapped', { style: { target: 'wrapper' }, canHaveChildren: true }),
    ),
  ],
});

export const pack = (name: string) => ({ source: 'pack', pack: 'test', name }) as const;

export interface RenderOptions extends Partial<Omit<CanvasRendererProps, 'source'>> {
  registry?: Registry;
}

/** Renders `doc` from its first page root with the test pack registered. */
export function renderCanvas(doc: CanvasDocument, options: RenderOptions = {}) {
  const source = createDocumentSource(doc);
  let registry = options.registry;
  if (registry === undefined) {
    registry = createRegistry();
    registry.registerPack(testPack());
  }
  const rootId = options.rootId ?? Object.values(doc.pages)[0]?.root ?? 'root';
  const view = render(
    <CanvasRenderer {...options} source={source} registry={registry} rootId={rootId} />,
  );
  return {
    source,
    registry,
    view,
    /** Applies ops through @linkly/ir, as the editor and runtime do. */
    apply(ops: Op[]) {
      act(() => source.setDocument(applyOps(source.getSnapshot(), ops).doc));
    },
    el(id: string): HTMLElement | null {
      return view.container.querySelector(`[data-lc-id="${id}"]`);
    },
    /** The first element with class `lc-<id>`: how a node inside a local instance is found. */
    byClass(id: string): HTMLElement | null {
      return view.container.querySelector(`.lc-${id}`);
    },
    styleText(): string {
      return view.container.querySelector('style[data-lc-styles]')?.textContent ?? '';
    },
  };
}
