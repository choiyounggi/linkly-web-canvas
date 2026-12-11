// Extract and detach as plans: each returns plain ops (addComponent, remove,
// insert, …) for the editor to dispatch as one undo step. Undo needs nothing
// new because every op already has its inverse. A plan never changes `doc`.
import {
  componentNamedLike,
  findInstances,
  isComponentName,
  resolveInstance,
  walk,
} from './components';
import { collectSubtree, findParent, lookup, rootIds } from './document';
import { OpError } from './errors';
import type { IdGenerator } from './id';
import { applyOps } from './ops';
import type {
  CanvasDocument,
  CanvasNode,
  ComponentPropDef,
  InteractionState,
  Layout,
  NodeId,
  Op,
  PropField,
  ResponsiveBreakpoint,
  Style,
  VariantDef,
  VariantStyles,
} from './types';
import { isVariantValue } from './variants';

export interface ExtractComponentOptions {
  /** Siblings under one parent, in any order (at least one). */
  ids: readonly NodeId[];
  /** PascalCase, unique among local components. */
  name: string;
  /** Values to expose as component props, addressed by the original node ids. */
  expose: readonly { node: NodeId; field: PropField; name: string }[];
  newId: IdGenerator;
}

export interface DetachInstanceOptions {
  id: NodeId;
  newId: IdGenerator;
}

const getNode = (doc: CanvasDocument, id: NodeId): CanvasNode => {
  const node = lookup(doc.nodes, id);
  if (node === undefined) throw new OpError('NODE_NOT_FOUND', `node ${id} does not exist`);
  return node;
};

/** True when `id` or one of its ancestors has meta.locked. */
function isEffectivelyLocked(doc: CanvasDocument, id: NodeId): boolean {
  const seen = new Set<NodeId>();
  for (let current: NodeId | undefined = id; current !== undefined && !seen.has(current);) {
    seen.add(current);
    if (lookup(doc.nodes, current)?.meta?.locked === true) return true;
    current = findParent(doc, current);
  }
  return false;
}

/** `style` without x and y. */
const withoutPosition = (style: Style): Style => {
  const rest = { ...style };
  delete rest.x;
  delete rest.y;
  return rest;
};

/** The keys of `style` named in `keys` that are set. */
const pick = (style: Style, keys: readonly (keyof Style)[]): Style =>
  Object.fromEntries(
    keys.filter((key) => style[key] !== undefined).map((key) => [key, style[key]]),
  ) as Style;

/**
 * Deep copies of the tree under `rootId` in `nodes`, pre-order, each with a
 * new id from `newId('n')` and its children remapped. `source` is dropped
 * (the copy is not the imported code). `ids` maps old id → new id.
 */
function cloneTree(
  nodes: Record<NodeId, CanvasNode>,
  rootId: NodeId,
  newId: IdGenerator,
  ids: Map<NodeId, NodeId>,
): CanvasNode[] {
  const originals = walk(nodes, rootId);
  for (const node of originals) ids.set(node.id, newId('n'));
  return originals.map((node) => {
    const copy = JSON.parse(JSON.stringify(node)) as CanvasNode;
    delete copy.source;
    return {
      ...copy,
      id: ids.get(node.id) as NodeId,
      children: node.children.flatMap((child) => ids.get(child) ?? []),
    };
  });
}

const omitVariantStyles = (node: CanvasNode): CanvasNode => {
  const copy = { ...node };
  delete copy.variantStyles;
  return copy;
};

/** Applies `ops` to a throwaway result so a plan fails here, not at dispatch. */
function checkApplies(doc: CanvasDocument, ops: Op[]): Op[] {
  applyOps(doc, ops);
  return ops;
}

/**
 * Ops that turn sibling nodes `ids` into a new local component and put one
 * instance where the first of them was: [addComponent (definition + copies of
 * the nodes with new ids), remove each node, insert the instance].
 *
 * One node: its copy is the component root (its width and height stay there;
 * in a free parent its x and y go to the instance). Several: a new frame root
 * holds the copies in order, laid out like the parent if that is a stack
 * (direction, gap, align), else as a column stack with gap 0; the copies lose
 * x and y. `expose` becomes the component's props, retargeted to the copies.
 *
 * Throws OpError: NOT_SIBLINGS, LOCKED (a node or an ancestor is locked),
 * DUPLICATE_NAME, NODE_NOT_FOUND, COMPONENT_CYCLE, PROP_TARGET_IN_USE (a
 * selected node is, or holds, a prop target of the component it sits in),
 * HAS_VARIANT_STYLES (a selected node or a descendant has variant styles of
 * the component it sits in), or
 * INVALID_OP (no ids, a repeated id, a page or component root, a name that is
 * not PascalCase, an exposed node outside the selection, a bad prop).
 */
export function planExtractComponent(doc: CanvasDocument, opts: ExtractComponentOptions): Op[] {
  const { ids, name, expose, newId } = opts;
  if (ids.length === 0) throw new OpError('INVALID_OP', 'nothing to extract');
  if (new Set(ids).size !== ids.length) throw new OpError('INVALID_OP', 'ids repeat');
  for (const id of ids) getNode(doc, id);
  const roots = rootIds(doc);
  for (const id of ids) {
    if (roots.has(id)) throw new OpError('INVALID_OP', `node ${id} is a page or component root`);
  }
  const parentIds = new Set(ids.map((id) => findParent(doc, id)));
  const [parentId] = parentIds;
  if (parentIds.size > 1) {
    throw new OpError('NOT_SIBLINGS', `nodes ${ids.join(', ')} do not share one parent`);
  }
  if (parentId === undefined) throw new OpError('INVALID_OP', `node ${ids[0]} has no parent`);
  const parent = getNode(doc, parentId);
  const ordered = [...ids].sort((a, b) => parent.children.indexOf(a) - parent.children.indexOf(b));
  for (const id of ordered) {
    if (isEffectivelyLocked(doc, id)) throw new OpError('LOCKED', `node ${id} is locked`);
  }
  if (!isComponentName(name)) {
    throw new OpError('INVALID_OP', `component name ${JSON.stringify(name)} is not PascalCase`);
  }
  const clash = componentNamedLike(doc, name);
  if (clash !== undefined) {
    throw new OpError('DUPLICATE_NAME', `component ${clash.id} is already named ${clash.name}`);
  }

  for (const id of ordered) {
    const styled = walk(doc.nodes, id).find((node) => node.variantStyles !== undefined);
    if (styled !== undefined) {
      throw new OpError(
        'HAS_VARIANT_STYLES',
        `node ${styled.id} has variant styles of the component it sits in`,
      );
    }
  }

  const componentId = newId('c');
  const idMap = new Map<NodeId, NodeId>();
  const copies = ordered.map((id) => cloneTree(doc.nodes, id, newId, idMap));
  let nodes: CanvasNode[];
  if (copies.length === 1) {
    const [root, ...rest] = copies[0] as CanvasNode[];
    nodes = [
      { ...(root as CanvasNode), style: withoutPosition((root as CanvasNode).style) },
      ...rest,
    ];
  } else {
    const layout: Layout =
      parent.layout.mode === 'stack'
        ? {
            mode: 'stack',
            direction: parent.layout.direction,
            gap: parent.layout.gap,
            align: parent.layout.align,
            justify: 'start',
            wrap: false,
          }
        : {
            mode: 'stack',
            direction: 'column',
            gap: 0,
            align: 'start',
            justify: 'start',
            wrap: false,
          };
    const root: CanvasNode = {
      id: newId('n'),
      kind: 'frame',
      props: {},
      layout,
      style: {},
      children: copies.map((tree) => (tree[0] as CanvasNode).id),
    };
    // The root is always a stack, never free, so x and y would mean nothing.
    nodes = [
      root,
      ...copies.flatMap(([top, ...rest]) => [
        { ...(top as CanvasNode), style: withoutPosition((top as CanvasNode).style) },
        ...rest,
      ]),
    ];
  }

  const props: ComponentPropDef[] = expose.map((entry) => {
    const copy = idMap.get(entry.node);
    if (copy === undefined) {
      throw new OpError('INVALID_OP', `exposed node ${entry.node} is not in the selection`);
    }
    return { name: entry.name, target: { node: copy, field: entry.field } };
  });

  const first = getNode(doc, ordered[0] as NodeId);
  const instance: CanvasNode = {
    id: newId('n'),
    kind: 'instance',
    component: { source: 'local', id: componentId },
    props: {},
    layout: { mode: 'none' },
    style: parent.layout.mode === 'free' ? pick(first.style, ['x', 'y']) : {},
    children: [],
  };
  return checkApplies(doc, [
    {
      t: 'addComponent',
      component: { id: componentId, name, root: (nodes[0] as CanvasNode).id, props },
      nodes,
    },
    ...ordered.map((id): Op => ({ t: 'remove', id })),
    { t: 'insert', parent: parent.id, index: parent.children.indexOf(first.id), nodes: [instance] },
  ]);
}

/**
 * Ops that replace local instance `id` with a copy (new ids) of its
 * component's tree in the same place: [remove the instance, insert the copy].
 * The copy has the instance's overrides applied and the variant styles of
 * its chosen options (the axis default where it chose none) baked into each
 * node's style, without variantStyles; its root gets the
 * instance's x, y, width and height (those it sets), and the instance's meta,
 * responsive and state styles merged over its own, and the instance's own
 * variantStyles (on the axes of the component it sits in) unbaked. Local instances inside
 * the component stay instances: this detaches one level.
 *
 * Throws OpError: NODE_NOT_FOUND, INVALID_OP when `id` is not an instance of
 * a local component or has no parent, PROP_TARGET_IN_USE when it is a prop
 * target of a component.
 */
export function planDetachInstance(doc: CanvasDocument, opts: DetachInstanceOptions): Op[] {
  const instance = getNode(doc, opts.id);
  const resolved = resolveInstance(doc, opts.id);
  const parentId = findParent(doc, opts.id);
  if (parentId === undefined) throw new OpError('INVALID_OP', `node ${opts.id} has no parent`);
  const parent = getNode(doc, parentId);
  // resolveInstance already merged the chosen options into each style.
  const [root, ...rest] = cloneTree(resolved.nodes, resolved.root, opts.newId, new Map()).map(
    (node) => (node.variantStyles === undefined ? node : omitVariantStyles(node)),
  );
  const placement = pick(instance.style, ['x', 'y', 'width', 'height']);
  const copy: CanvasNode = {
    ...(root as CanvasNode),
    style: { ...(root as CanvasNode).style, ...placement },
  };
  // The instance's meta (name, hidden, locked) and its responsive and state
  // styles describe the instance where it sits, so they win over the root's.
  if (instance.meta !== undefined) copy.meta = { ...copy.meta, ...instance.meta };
  if (instance.responsive !== undefined) {
    const responsive = { ...copy.responsive };
    for (const [bp, style] of Object.entries(instance.responsive) as [
      ResponsiveBreakpoint,
      Style,
    ][]) {
      responsive[bp] = { ...responsive[bp], ...style };
    }
    copy.responsive = responsive;
  }
  if (instance.states !== undefined) {
    const states = { ...copy.states };
    for (const [state, style] of Object.entries(instance.states) as [InteractionState, Style][]) {
      states[state] = { ...states[state], ...style };
    }
    copy.states = states;
  }
  // An instance inside another component's tree may have variant styles on
  // that component's axes; the copy takes its place there, so it keeps them.
  if (instance.variantStyles !== undefined) {
    copy.variantStyles = JSON.parse(JSON.stringify(instance.variantStyles)) as VariantStyles;
  }
  return checkApplies(doc, [
    { t: 'remove', id: opts.id },
    {
      t: 'insert',
      parent: parent.id,
      index: parent.children.indexOf(opts.id),
      nodes: [copy, ...rest],
    },
  ]);
}

/** Rename variant axis `axis` (`{ axis, to }`) or its option `option` (`{ axis, option, to }`). */
export type VariantRename =
  { axis: string; to: string } | { axis: string; option: string; to: string };

/** `record` with key `from` renamed `to`, in the same key order. */
const renameKey = <T>(record: Record<string, T>, from: string, to: string): Record<string, T> =>
  Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key === from ? to : key, value]),
  );

/**
 * One setComponent op that renames an axis of component `componentId`, or one
 * of its options (the default too when it is that option). The node variant
 * styles and instance values under the old name move to the new one, so
 * every instance resolves as before, and the op's inverse undoes it all. The
 * new name follows the axis rules; renaming to the same name, or to the same
 * name in another case, is allowed.
 *
 * Throws OpError: INVALID_OP when the component does not exist or the new
 * name breaks an axis rule (form, an option repeated with case ignored),
 * UNKNOWN_VARIANT for an axis or option the component lacks, DUPLICATE_NAME
 * when a new axis name is another axis's or an exposed prop's (case ignored).
 */
export function planRenameVariant(
  doc: CanvasDocument,
  componentId: string,
  rename: VariantRename,
): Op[] {
  const component = lookup(doc.components, componentId);
  if (component === undefined) {
    throw new OpError('INVALID_OP', `component ${componentId} does not exist`);
  }
  const variants = component.variants ?? [];
  const axis = variants.find((candidate) => candidate.name === rename.axis);
  if (axis === undefined) {
    throw new OpError('UNKNOWN_VARIANT', `component ${componentId} has no axis ${rename.axis}`);
  }
  const option = 'option' in rename ? rename.option : undefined;
  if (option !== undefined && !axis.options.includes(option)) {
    throw new OpError('UNKNOWN_VARIANT', `axis ${axis.name} has no option ${option}`);
  }
  const { to } = rename;
  const renamed: VariantDef =
    option === undefined
      ? { ...axis, name: to }
      : {
          ...axis,
          options: axis.options.map((candidate) => (candidate === option ? to : candidate)),
          default: axis.default === option ? to : axis.default,
        };

  const variantStyles: Record<NodeId, VariantStyles> = {};
  for (const node of collectSubtree(doc, component.root)) {
    const styles = node.variantStyles;
    const layers = styles === undefined ? undefined : lookup(styles, axis.name);
    if (styles === undefined || layers === undefined) continue;
    variantStyles[node.id] =
      option === undefined
        ? renameKey(styles, axis.name, to)
        : { ...styles, [axis.name]: renameKey(layers, option, to) };
  }
  const instanceProps: Record<NodeId, Record<string, unknown>> = {};
  for (const id of findInstances(doc, componentId)) {
    const value = (doc.nodes[id] as CanvasNode).props[axis.name];
    if (!isVariantValue(axis, value)) continue;
    // setComponent drops the value under the old axis name; put it back under the new one.
    if (option === undefined) instanceProps[id] = { [to]: value };
    else if (value === option) instanceProps[id] = { [axis.name]: to };
  }

  return checkApplies(doc, [
    {
      t: 'setComponent',
      id: componentId,
      patch: { variants: variants.map((candidate) => (candidate === axis ? renamed : candidate)) },
      ...(Object.keys(variantStyles).length === 0 ? {} : { variantStyles }),
      ...(Object.keys(instanceProps).length === 0 ? {} : { instanceProps }),
    },
  ]);
}
