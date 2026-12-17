import { OpError } from './errors';
import { createId, type IdGenerator } from './id';
import type { Breakpoint, CanvasDocument, CanvasNode, Layout, NodeId, TokenRef } from './types';

export interface CreateEmptyDocumentOptions {
  /** Defaults to createId; inject a deterministic one in tests. */
  idGenerator?: IdGenerator;
}

/** One 'Home' page at route '/' whose root is an empty column-stack frame. */
export function createEmptyDocument(opts: CreateEmptyDocumentOptions = {}): CanvasDocument {
  const nextId = opts.idGenerator ?? createId;
  const pageId = nextId('p');
  const rootId = nextId('n');
  return {
    schemaVersion: 1,
    pages: { [pageId]: { id: pageId, name: 'Home', route: '/', root: rootId } },
    nodes: {
      [rootId]: {
        id: rootId,
        kind: 'frame',
        props: {},
        layout: {
          mode: 'stack',
          direction: 'column',
          gap: 0,
          align: 'stretch',
          justify: 'start',
          wrap: false,
        },
        style: {},
        children: [],
      },
    },
    components: {},
    tokens: {},
  };
}

/** Own-property lookup, so ids such as 'constructor' never hit Object.prototype. */
export const lookup = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** Ids that are a page or component root and therefore have no parent. */
export function rootIds(doc: CanvasDocument): Set<NodeId> {
  const roots = new Set<NodeId>();
  for (const page of Object.values(doc.pages)) roots.add(page.root);
  for (const component of Object.values(doc.components)) roots.add(component.root);
  return roots;
}

/** The id of the node whose children contain `id`, or undefined for roots and unknown ids. */
export function findParent(doc: CanvasDocument, id: NodeId): NodeId | undefined {
  for (const node of Object.values(doc.nodes)) {
    if (node.children.includes(id)) return node.id;
  }
  return undefined;
}

/**
 * The node and all its descendants in pre-order (the node first). Throws
 * NODE_NOT_FOUND for an unknown id or a missing child, and CYCLE if a node
 * repeats, so it never loops on a broken document.
 */
export function collectSubtree(doc: CanvasDocument, id: NodeId): CanvasNode[] {
  const out: CanvasNode[] = [];
  const seen = new Set<NodeId>();
  const stack: NodeId[] = [id];
  while (stack.length > 0) {
    const current = stack.pop() as NodeId;
    const node = lookup(doc.nodes, current);
    if (node === undefined) throw new OpError('NODE_NOT_FOUND', `node ${current} does not exist`);
    if (seen.has(current)) throw new OpError('CYCLE', `node ${current} appears twice under ${id}`);
    seen.add(current);
    out.push(node);
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i] as NodeId);
  }
  return out;
}

/**
 * The layout a node uses at `bp`: mobile falls back to tablet, tablet to the
 * base `layout`. The result is one of the node's own layout objects.
 */
export function layoutAt(
  node: Pick<CanvasNode, 'layout' | 'responsiveLayout'>,
  bp: Breakpoint,
): Layout {
  const layers = node.responsiveLayout;
  if (bp === 'mobile') return layers?.mobile ?? layers?.tablet ?? node.layout;
  if (bp === 'tablet') return layers?.tablet ?? node.layout;
  return node.layout;
}

/**
 * Why `node`'s responsiveLayout breaks the rules (a breakpoint layout of mode
 * 'none', or one on an instance or on a node whose base layout is 'none'), or
 * undefined when it has none or they are fine.
 */
export function responsiveLayoutProblem(node: CanvasNode): string | undefined {
  const layers = node.responsiveLayout;
  if (layers === undefined) return undefined;
  if (node.kind === 'instance') {
    return `instance ${node.id} cannot have breakpoint layouts (it uses its component's)`;
  }
  if (node.layout.mode === 'none') {
    return `node ${node.id} has layout none, so it cannot have breakpoint layouts`;
  }
  for (const [bp, layout] of Object.entries(layers)) {
    if (layout.mode === 'none') return `node ${node.id} ${bp} layout cannot be none`;
  }
  return undefined;
}

/** A `{ token }` object with no other keys. */
export function isTokenRef(value: unknown): value is TokenRef {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === 'token' && typeof (value as TokenRef).token === 'string';
}

export interface TokenUsage {
  nodeId: NodeId;
  /** Path inside the node, e.g. ['responsive', 'tablet', 'color']. */
  path: string[];
}

/**
 * Every token reference in one node: style, responsive, states, variant
 * styles, layout, breakpoint layouts and top-level props.
 */
export function nodeTokenRefs(node: CanvasNode): { name: string; path: string[] }[] {
  const out: { name: string; path: string[] }[] = [];
  const scan = (record: object, path: string[]): void => {
    for (const [key, value] of Object.entries(record)) {
      if (isTokenRef(value)) out.push({ name: value.token, path: [...path, key] });
    }
  };
  scan(node.style, ['style']);
  for (const [bp, style] of Object.entries(node.responsive ?? {})) scan(style, ['responsive', bp]);
  for (const [state, style] of Object.entries(node.states ?? {})) scan(style, ['states', state]);
  for (const [axis, options] of Object.entries(node.variantStyles ?? {})) {
    for (const [option, style] of Object.entries(options)) {
      scan(style, ['variantStyles', axis, option]);
    }
  }
  scan(node.layout, ['layout']);
  for (const [bp, layout] of Object.entries(node.responsiveLayout ?? {})) {
    scan(layout, ['responsiveLayout', bp]);
  }
  scan(node.props, ['props']);
  return out;
}

/**
 * `node` with every reference to token `from` pointing at `to`, in the same
 * places nodeTokenRefs looks; the same object when it has none.
 */
export function renameNodeTokenRefs(node: CanvasNode, from: string, to: string): CanvasNode {
  const rename = <T extends object>(record: T): T => {
    let out: T | undefined;
    for (const [key, value] of Object.entries(record)) {
      if (isTokenRef(value) && value.token === from) {
        out ??= { ...record };
        (out as Record<string, unknown>)[key] = { token: to };
      }
    }
    return out ?? record;
  };
  const renameEach = <T extends object>(layers: Record<string, T>): Record<string, T> => {
    let out: Record<string, T> | undefined;
    for (const [key, layer] of Object.entries(layers)) {
      const next = rename(layer);
      if (next !== layer) {
        out ??= { ...layers };
        out[key] = next;
      }
    }
    return out ?? layers;
  };

  const next: CanvasNode = { ...node };
  let changed = false;
  const put = <K extends keyof CanvasNode>(key: K, value: CanvasNode[K]): void => {
    if (value === node[key]) return;
    next[key] = value;
    changed = true;
  };
  put('style', rename(node.style));
  if (node.responsive !== undefined) put('responsive', renameEach(node.responsive));
  if (node.states !== undefined) put('states', renameEach(node.states));
  if (node.variantStyles !== undefined) {
    let styles: CanvasNode['variantStyles'] = node.variantStyles;
    for (const [axis, options] of Object.entries(node.variantStyles)) {
      const renamed = renameEach(options);
      if (renamed !== options) styles = { ...styles, [axis]: renamed };
    }
    put('variantStyles', styles);
  }
  put('layout', rename(node.layout));
  if (node.responsiveLayout !== undefined) {
    put('responsiveLayout', renameEach(node.responsiveLayout));
  }
  put('props', rename(node.props));
  return changed ? next : node;
}

/** Where token `name` is referenced, in node order. Empty when unused. */
export function tokenUsages(doc: CanvasDocument, name: string): TokenUsage[] {
  const out: TokenUsage[] = [];
  for (const node of Object.values(doc.nodes)) {
    for (const ref of nodeTokenRefs(node)) {
      if (ref.name === name) out.push({ nodeId: node.id, path: ref.path });
    }
  }
  return out;
}
