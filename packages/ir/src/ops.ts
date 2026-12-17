// findParent scans every node (O(N)) on remove and move; a parent index is planned for
// the T1.8 store.
import {
  collectSubtree,
  findParent,
  isTokenRef,
  lookup,
  nodeTokenRefs,
  renameNodeTokenRefs,
  responsiveLayoutProblem,
  rootIds,
  tokenUsages,
} from './document';
import { isValidTokenName, TOKEN_NAME_MAX, tokenNameClash, tokenVarName } from './tokens';
import {
  checkNoNewCycle,
  fieldFits,
  findInstances,
  hasLocalInstance,
  componentNamedLike,
  isComponentName,
  localComponentOf,
  ownerComponent,
  walk,
} from './components';
import { OpError } from './errors';
import { packIdProblem, packRefProblems, packUsages } from './packs';
import { opSchema } from './schema';
import type {
  AddComponentOp,
  AddPageOp,
  CanvasDocument,
  CanvasNode,
  ComponentDef,
  ComponentPropDef,
  InsertOp,
  MoveOp,
  NodeId,
  Op,
  RemoveComponentOp,
  RemoveOp,
  RemovePageOp,
  RenameTokenOp,
  SetComponentOp,
  SetEventOp,
  SetLayoutOp,
  SetMetaOp,
  SetPackOp,
  SetPropsOp,
  SetStyleOp,
  SetTextOp,
  SetTokenOp,
  Style,
  TokenValue,
  VariantDef,
  VariantStyles,
} from './types';
import { isValidEventName, isValidPropName } from './names';
import { propsSampleProblem, sampleProblemText } from './samples';
import {
  isVariantValue,
  prunedVariantStyles,
  variantDefProblems,
  variantStylesProblems,
} from './variants';

export interface ApplyResult {
  doc: CanvasDocument;
  /** Applying this to `doc` gives back the input document. */
  inverse: Op;
}

export interface ApplyManyResult {
  doc: CanvasDocument;
  /** Already reversed: applyOps(result.doc, result.inverses) restores the input. */
  inverses: Op[];
}

/**
 * Applies one op without mutating `doc`. Nodes the op does not touch keep
 * their object identity in the result, and an op that changes nothing returns
 * `doc` itself (with an inverse that also changes nothing). Throws OpError and
 * leaves `doc` as is when the op cannot be applied.
 */
export function applyOp(doc: CanvasDocument, op: Op): ApplyResult {
  const parsed = opSchema.safeParse(op);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.map(String).join('.') || '(op)'}: ${issue.message}`)
      .join('; ');
    throw new OpError('INVALID_OP', detail);
  }
  switch (op.t) {
    case 'insert':
      return insert(doc, op);
    case 'remove':
      return remove(doc, op);
    case 'move':
      return move(doc, op);
    case 'setStyle':
      return setStyle(doc, op);
    case 'setLayout':
      return setLayout(doc, op);
    case 'setText':
      return setText(doc, op);
    case 'setProps':
      return setProps(doc, op);
    case 'setEvent':
      return setEvent(doc, op);
    case 'setMeta':
      return setMeta(doc, op);
    case 'setToken':
      return setToken(doc, op);
    case 'renameToken':
      return renameToken(doc, op);
    case 'setPack':
      return setPack(doc, op);
    case 'addPage':
      return addPage(doc, op);
    case 'removePage':
      return removePage(doc, op);
    case 'addComponent':
      return addComponent(doc, op);
    case 'removeComponent':
      return removeComponent(doc, op);
    case 'setComponent':
      return setComponent(doc, op);
  }
}

/** Applies ops in order; all or nothing (the first failing op throws). */
export function applyOps(doc: CanvasDocument, ops: readonly Op[]): ApplyManyResult {
  let current = doc;
  const inverses: Op[] = [];
  for (const op of ops) {
    const result = applyOp(current, op);
    current = result.doc;
    inverses.unshift(result.inverse);
  }
  return { doc: current, inverses };
}

// ---------------------------------------------------------------------------
// helpers

const getNode = (doc: CanvasDocument, id: NodeId): CanvasNode => {
  const node = lookup(doc.nodes, id);
  if (node === undefined) throw new OpError('NODE_NOT_FOUND', `node ${id} does not exist`);
  return node;
};

const checkIndex = (index: number, length: number): void => {
  if (index < 0 || index > length) {
    throw new OpError('INDEX_OUT_OF_RANGE', `index ${index} is outside 0..${length}`);
  }
};

const withNodes = (doc: CanvasDocument, nodes: Record<NodeId, CanvasNode>): CanvasDocument => ({
  ...doc,
  nodes,
});

const replaceNode = (doc: CanvasDocument, node: CanvasNode): CanvasDocument =>
  withNodes(doc, { ...doc.nodes, [node.id]: node });

const inserted = <T>(list: readonly T[], index: number, item: T): T[] => [
  ...list.slice(0, index),
  item,
  ...list.slice(index),
];

/** Copy of `record` without `key`. */
const omit = <T extends object, K extends keyof T>(record: T, key: K): T => {
  const copy = { ...record };
  delete copy[key];
  return copy;
};

/** Deep equality for JSON values (documents hold nothing else). */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a);
  return (
    aKeys.length === Object.keys(b).length &&
    aKeys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  );
}

/**
 * Applies a patch where `null` deletes; returns the new record, the patch
 * that undoes it (keys that did not exist come back as `null`) and whether
 * any key actually changed.
 */
function patchRecord<T extends object>(
  record: T,
  patch: Record<string, unknown>,
): { next: T; undo: Record<string, unknown>; changed: boolean } {
  const current = record as Record<string, unknown>;
  const next: Record<string, unknown> = { ...current };
  const undo: Record<string, unknown> = {};
  let changed = false;
  for (const [key, value] of Object.entries(patch)) {
    const exists = Object.hasOwn(current, key);
    undo[key] = exists ? current[key] : null;
    if (value === null) {
      changed ||= exists;
      delete next[key];
    } else {
      changed ||= !exists || !sameJson(current[key], value);
      next[key] = value;
    }
  }
  return { next: next as T, undo, changed };
}

const isEmpty = (record: object): boolean => Object.keys(record).length === 0;

/** Sets `node[key]` to `value`, or removes the key when `value` is empty. */
function setOptional<
  K extends 'responsive' | 'responsiveLayout' | 'states' | 'variantStyles' | 'events' | 'meta',
>(node: CanvasNode, key: K, value: NonNullable<CanvasNode[K]>): CanvasNode {
  return isEmpty(value) ? omit(node, key) : { ...node, [key]: value };
}

/** INVALID_SAMPLE when a binding in `props` carries a sample that breaks the rules of samples.ts. */
const checkSamples = (props: Readonly<Record<string, unknown>>, where: string): void => {
  const found = propsSampleProblem(props);
  if (found !== undefined) {
    throw new OpError(
      'INVALID_SAMPLE',
      `${where}.${found.prop}.sample: ${sampleProblemText(found.problem)}`,
    );
  }
};

/** INVALID_OP unless `event` is an event name and `handler` a name the generated view can take as a prop. */
const checkEvent = (event: string, handler: string, where: string): void => {
  if (!isValidEventName(event)) {
    throw new OpError('INVALID_OP', `${where}: event ${JSON.stringify(event)} is not onX`);
  }
  if (!isValidPropName(handler)) {
    throw new OpError(
      'INVALID_OP',
      `${where}.${event}: handler ${JSON.stringify(handler)} is not a JS identifier a prop may have`,
    );
  }
};

const checkTokens = (doc: CanvasDocument, values: object, where: string): void => {
  for (const [key, value] of Object.entries(values)) {
    if (isTokenRef(value) && !Object.hasOwn(doc.tokens, value.token)) {
      throw new OpError(
        'TOKEN_NOT_FOUND',
        `${where}.${key} references missing token ${value.token}`,
      );
    }
  }
};

/**
 * Checks nodes an insert, addPage or addComponent brings in: ids are new,
 * nodes[0] is the root and every other node is reached from it exactly once,
 * and each node's token, component and handler references resolve. A local
 * instance may only override props its component exposes
 * (UNKNOWN_INSTANCE_PROP otherwise). `adding` is a component the same op
 * adds, which its own tree may reference (the cycle check then reports it).
 */
function checkNewSubtree(
  doc: CanvasDocument,
  nodes: readonly CanvasNode[],
  adding?: ComponentDef,
): void {
  const byId = new Map<NodeId, CanvasNode>();
  for (const node of nodes) {
    if (Object.hasOwn(doc.nodes, node.id) || byId.has(node.id)) {
      throw new OpError('DUPLICATE_ID', `node id ${node.id} already exists`);
    }
    byId.set(node.id, node);
  }
  const root = nodes[0] as CanvasNode;
  const seen = new Set<NodeId>([root.id]);
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop() as CanvasNode;
    for (const child of node.children) {
      const childNode = byId.get(child);
      if (childNode === undefined) {
        throw new OpError('INVALID_OP', `child ${child} of ${node.id} is not in the op's nodes`);
      }
      if (seen.has(child)) {
        throw new OpError('INVALID_OP', `node ${child} appears more than once in the subtree`);
      }
      seen.add(child);
      stack.push(childNode);
    }
  }
  if (seen.size !== nodes.length) {
    const extra = nodes.filter((n) => !seen.has(n.id)).map((n) => n.id);
    throw new OpError('INVALID_OP', `nodes not under ${root.id}: ${extra.join(', ')}`);
  }
  for (const node of nodes) {
    for (const { name, path } of nodeTokenRefs(node)) {
      if (!Object.hasOwn(doc.tokens, name)) {
        throw new OpError(
          'TOKEN_NOT_FOUND',
          `${node.id}.${path.join('.')} references missing token ${name}`,
        );
      }
    }
    if (node.kind === 'instance' && node.component === undefined) {
      throw new OpError('INVALID_OP', `instance ${node.id} has no component`);
    }
    const layoutProblem = responsiveLayoutProblem(node);
    if (layoutProblem !== undefined) throw new OpError('INVALID_RESPONSIVE_LAYOUT', layoutProblem);
    const usedId = localComponentOf(node);
    if (usedId !== undefined) {
      const used = usedId === adding?.id ? adding : lookup(doc.components, usedId);
      if (used === undefined) {
        throw new OpError('INVALID_OP', `local component ${usedId} does not exist`);
      }
      checkOverrides(used, node.id, node.props);
    }
    for (const [event, handler] of Object.entries(node.events ?? {})) {
      checkEvent(event, handler, `${node.id}.events`);
    }
    checkSamples(node.props, `${node.id}.props`);
  }
}

/**
 * UNKNOWN_INSTANCE_PROP when a key of `props` is neither a prop `component`
 * exposes nor one of its variant axes, UNKNOWN_VARIANT_VALUE when an axis's
 * value is not one of its options (a token, binding or number included).
 */
function checkOverrides(
  component: ComponentDef,
  instanceId: NodeId,
  props: Record<string, unknown>,
): void {
  const axes = component.variants ?? [];
  const known = new Set([...component.props.map((prop) => prop.name), ...axes.map((a) => a.name)]);
  const unknown = Object.keys(props).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    throw new OpError(
      'UNKNOWN_INSTANCE_PROP',
      `instance ${instanceId}: component ${component.id} does not expose ${unknown.join(', ')}`,
    );
  }
  for (const axis of axes) {
    if (Object.hasOwn(props, axis.name) && !isVariantValue(axis, props[axis.name])) {
      throw new OpError(
        'UNKNOWN_VARIANT_VALUE',
        `instance ${instanceId}: ${JSON.stringify(props[axis.name])} is not an option of axis ${axis.name} of component ${component.id}`,
      );
    }
  }
}

/** The axes of the component whose tree holds `id` ([] if it has none), undefined outside every component. */
function variantsAt(doc: CanvasDocument, id: NodeId): VariantDef[] | undefined {
  const owner = ownerComponent(doc, id);
  if (owner === undefined) return undefined;
  return lookup(doc.components, owner)?.variants ?? [];
}

/**
 * UNKNOWN_VARIANT or TOO_MANY_VARIANT_COMBINATIONS for the first node of
 * `nodes` whose variantStyles do not fit `variants` (undefined: the nodes are
 * in no component, where no node may have them).
 */
function checkVariantStyles(
  variants: readonly VariantDef[] | undefined,
  nodes: Iterable<{ id: NodeId; variantStyles?: VariantStyles | undefined }>,
): void {
  for (const node of nodes) {
    if (node.variantStyles === undefined) continue;
    const [problem] = variantStylesProblems(variants, node.variantStyles);
    if (problem !== undefined) {
      const at = ['variantStyles', ...problem.path].join('.');
      throw new OpError(problem.code, `node ${node.id} ${at}: ${problem.message}`);
    }
  }
}

const hasVariantStyles = (nodes: readonly CanvasNode[]): boolean =>
  nodes.some((node) => node.variantStyles !== undefined);

/** DUPLICATE_NAME or INVALID_OP for the first problem variantDefProblems finds. */
function checkVariantDefs(
  variants: readonly VariantDef[],
  props: readonly ComponentPropDef[],
  where: string,
): void {
  const [problem] = variantDefProblems(variants, props);
  if (problem !== undefined) {
    const code = problem.code === 'DUPLICATE_NAME' ? 'DUPLICATE_NAME' : 'INVALID_OP';
    throw new OpError(code, `${where}: ${problem.message}`);
  }
}

/**
 * COMPONENT_CYCLE when `added` (now under `parentId` in `next`) sits in a
 * component tree and its instances lead back to that component. Nothing is
 * walked unless `added` holds a local instance and the parent is in a component.
 */
function checkCycleAt(next: CanvasDocument, parentId: NodeId, added: readonly CanvasNode[]): void {
  if (!hasLocalInstance(added)) return;
  const owner = ownerComponent(next, parentId);
  if (owner !== undefined) checkNoNewCycle(next, owner, added);
}

/** Parent and index of a non-root node; INVALID_OP if it is detached. */
function locate(doc: CanvasDocument, id: NodeId): { parent: CanvasNode; index: number } {
  const parentId = findParent(doc, id);
  if (parentId === undefined) throw new OpError('INVALID_OP', `node ${id} has no parent`);
  const parent = getNode(doc, parentId);
  return { parent, index: parent.children.indexOf(id) };
}

// ---------------------------------------------------------------------------
// ops

function insert(doc: CanvasDocument, op: InsertOp): ApplyResult {
  const parent = lookup(doc.nodes, op.parent);
  if (parent === undefined) throw new OpError('PARENT_NOT_FOUND', `parent ${op.parent} not found`);
  checkIndex(op.index, parent.children.length);
  checkNewSubtree(doc, op.nodes);
  const root = op.nodes[0] as CanvasNode;
  const nodes = { ...doc.nodes };
  for (const node of op.nodes) nodes[node.id] = node;
  nodes[parent.id] = { ...parent, children: inserted(parent.children, op.index, root.id) };
  const next = withNodes(doc, nodes);
  checkCycleAt(next, parent.id, op.nodes);
  if (hasVariantStyles(op.nodes)) checkVariantStyles(variantsAt(next, parent.id), op.nodes);
  return { doc: next, inverse: { t: 'remove', id: root.id } };
}

function remove(doc: CanvasDocument, op: RemoveOp): ApplyResult {
  getNode(doc, op.id);
  if (rootIds(doc).has(op.id)) {
    throw new OpError('ROOT_REMOVAL', `node ${op.id} is a page or component root`);
  }
  const { parent, index } = locate(doc, op.id);
  const subtree = collectSubtree(doc, op.id);
  const nodes = { ...doc.nodes };
  for (const node of subtree) delete nodes[node.id];
  nodes[parent.id] = { ...parent, children: parent.children.filter((c) => c !== op.id) };
  const next = withNodes(doc, nodes);
  checkPropTargetsKept(next, subtree);
  return { doc: next, inverse: { t: 'insert', parent: parent.id, index, nodes: subtree } };
}

/**
 * PROP_TARGET_IN_USE when a node of `moved` is the target of a component prop
 * and is no longer inside that component's tree in `next`. Keeps every prop
 * target inside its component, so removeComponent and setComponent can
 * always be undone; drop the prop with setComponent first.
 */
function checkPropTargetsKept(next: CanvasDocument, moved: readonly CanvasNode[]): void {
  const ids = new Set(moved.map((node) => node.id));
  for (const component of Object.values(next.components)) {
    let tree: Set<NodeId> | undefined;
    for (const { name, target } of component.props) {
      if (!ids.has(target.node)) continue;
      tree ??= new Set(walk(next.nodes, component.root).map((node) => node.id));
      if (!tree.has(target.node)) {
        throw new OpError(
          'PROP_TARGET_IN_USE',
          `node ${target.node} is the target of prop ${name} of component ${component.id}`,
        );
      }
    }
  }
}

function move(doc: CanvasDocument, op: MoveOp): ApplyResult {
  getNode(doc, op.id);
  const target = lookup(doc.nodes, op.parent);
  if (target === undefined) throw new OpError('PARENT_NOT_FOUND', `parent ${op.parent} not found`);
  if (rootIds(doc).has(op.id)) {
    throw new OpError('INVALID_OP', `node ${op.id} is a page or component root`);
  }
  const subtree = collectSubtree(doc, op.id);
  if (subtree.some((n) => n.id === op.parent)) {
    throw new OpError('CYCLE', `cannot move ${op.id} under itself or its descendant ${op.parent}`);
  }
  const { parent: from, index: fromIndex } = locate(doc, op.id);
  const inverse: MoveOp = { t: 'move', id: op.id, parent: from.id, index: fromIndex };
  if (from.id === target.id && op.index === fromIndex) return { doc, inverse };
  const fromChildren = from.children.filter((c) => c !== op.id);
  const nodes = { ...doc.nodes };
  if (from.id === target.id) {
    checkIndex(op.index, fromChildren.length);
    nodes[from.id] = { ...from, children: inserted(fromChildren, op.index, op.id) };
  } else {
    checkIndex(op.index, target.children.length);
    nodes[from.id] = { ...from, children: fromChildren };
    nodes[target.id] = { ...target, children: inserted(target.children, op.index, op.id) };
  }
  const next = withNodes(doc, nodes);
  if (from.id !== target.id) {
    checkCycleAt(next, target.id, subtree);
    checkPropTargetsKept(next, subtree);
    if (hasVariantStyles(subtree)) checkVariantStyles(variantsAt(next, target.id), subtree);
  }
  return { doc: next, inverse };
}

function setStyle(doc: CanvasDocument, op: SetStyleOp): ApplyResult {
  if (op.bp !== undefined && op.state !== undefined) {
    throw new OpError('INVALID_OP', 'bp and state cannot be combined in M1');
  }
  if (op.variant !== undefined && (op.bp !== undefined || op.state !== undefined)) {
    throw new OpError('INVALID_OP', 'variant cannot be combined with bp or state');
  }
  const node = getNode(doc, op.id);
  checkTokens(doc, op.patch, `setStyle ${op.id}`);
  if (op.variant !== undefined) return setVariantStyle(doc, node, op, op.variant);
  const scope =
    op.bp !== undefined ? { bp: op.bp } : op.state !== undefined ? { state: op.state } : {};
  const target =
    op.bp !== undefined
      ? node.responsive?.[op.bp]
      : op.state !== undefined
        ? node.states?.[op.state]
        : node.style;
  const result = patchRecord<Style>(target ?? {}, op.patch);
  const inverse: SetStyleOp = { t: 'setStyle', id: op.id, ...scope, patch: result.undo };
  if (!result.changed) return { doc, inverse };

  let next: CanvasNode;
  if (op.bp !== undefined) {
    const responsive = node.responsive ?? {};
    const nextResponsive = isEmpty(result.next)
      ? omit(responsive, op.bp)
      : { ...responsive, [op.bp]: result.next };
    next = setOptional(node, 'responsive', nextResponsive);
  } else if (op.state !== undefined) {
    const states = node.states ?? {};
    const nextStates = isEmpty(result.next)
      ? omit(states, op.state)
      : { ...states, [op.state]: result.next };
    next = setOptional(node, 'states', nextStates);
  } else {
    next = { ...node, style: result.next };
  }
  return { doc: replaceNode(doc, next), inverse };
}

/**
 * setStyle on the `variant` layer: UNKNOWN_VARIANT when the node is in no
 * component or its component has no such axis or option,
 * TOO_MANY_VARIANT_COMBINATIONS when the node's styled axes would give more
 * than 64 option combinations. Empty layers and axes are dropped.
 */
function setVariantStyle(
  doc: CanvasDocument,
  node: CanvasNode,
  op: SetStyleOp,
  variant: { axis: string; option: string },
): ApplyResult {
  const variants = variantsAt(doc, node.id);
  if (variants === undefined) {
    throw new OpError('UNKNOWN_VARIANT', `node ${node.id} is not in a component`);
  }
  const axis = variants.find((candidate) => candidate.name === variant.axis);
  if (axis === undefined || !axis.options.includes(variant.option)) {
    throw new OpError(
      'UNKNOWN_VARIANT',
      `the component of node ${node.id} has no variant ${variant.axis}=${variant.option}`,
    );
  }
  const styles = node.variantStyles ?? {};
  const options = lookup(styles, axis.name) ?? {};
  const result = patchRecord<Style>(lookup(options, variant.option) ?? {}, op.patch);
  const inverse: SetStyleOp = { t: 'setStyle', id: op.id, variant, patch: result.undo };
  if (!result.changed) return { doc, inverse };
  const nextStyles = prunedVariantStyles({
    ...styles,
    [axis.name]: { ...options, [variant.option]: result.next },
  });
  const next = setOptional(node, 'variantStyles', nextStyles);
  checkVariantStyles(variants, [next]);
  return { doc: replaceNode(doc, next), inverse };
}

/**
 * Base layout without `bp`; with `bp`, that breakpoint's layout (null removes
 * it, and removing the last one removes `responsiveLayout`). Values equal to
 * a lower layer are kept as given. INVALID_RESPONSIVE_LAYOUT for a breakpoint
 * layout of mode 'none' or on an instance or a node whose base layout is
 * 'none', and for a base 'none' on a node that has breakpoint layouts.
 */
function setLayout(doc: CanvasDocument, op: SetLayoutOp): ApplyResult {
  const node = getNode(doc, op.id);
  const where = op.bp === undefined ? `setLayout ${op.id}` : `setLayout ${op.id} ${op.bp}`;
  if (op.layout !== null) checkTokens(doc, op.layout, where);
  if (op.bp === undefined) {
    if (op.layout === null) throw new OpError('INVALID_OP', `${where}: layout cannot be null`);
    const inverse: SetLayoutOp = { t: 'setLayout', id: op.id, layout: node.layout };
    if (sameJson(node.layout, op.layout)) return { doc, inverse };
    if (op.layout.mode === 'none' && node.responsiveLayout !== undefined) {
      throw new OpError(
        'INVALID_RESPONSIVE_LAYOUT',
        `${where}: remove the breakpoint layouts before setting layout none`,
      );
    }
    return { doc: replaceNode(doc, { ...node, layout: op.layout }), inverse };
  }
  const layers = node.responsiveLayout ?? {};
  const previous = layers[op.bp] ?? null;
  const inverse: SetLayoutOp = { t: 'setLayout', id: op.id, bp: op.bp, layout: previous };
  if (sameJson(previous, op.layout)) return { doc, inverse };
  const nextLayers = op.layout === null ? omit(layers, op.bp) : { ...layers, [op.bp]: op.layout };
  const next = setOptional(node, 'responsiveLayout', nextLayers);
  const problem = responsiveLayoutProblem(next);
  if (problem !== undefined) throw new OpError('INVALID_RESPONSIVE_LAYOUT', `${where}: ${problem}`);
  return { doc: replaceNode(doc, next), inverse };
}

function setText(doc: CanvasDocument, op: SetTextOp): ApplyResult {
  const node = getNode(doc, op.id);
  if (node.kind !== 'text') throw new OpError('INVALID_OP', `node ${op.id} is not a text node`);
  const inverse: SetTextOp = { t: 'setText', id: op.id, text: node.text ?? null };
  if (op.text === inverse.text) return { doc, inverse };
  const next = op.text === null ? omit(node, 'text') : { ...node, text: op.text };
  return { doc: replaceNode(doc, next), inverse };
}

function setProps(doc: CanvasDocument, op: SetPropsOp): ApplyResult {
  const node = getNode(doc, op.id);
  checkTokens(doc, op.patch, `setProps ${op.id}`);
  checkSamples(op.patch, `setProps ${op.id}`);
  const componentId = localComponentOf(node);
  const component = componentId === undefined ? undefined : lookup(doc.components, componentId);
  if (component !== undefined) {
    // Deleting (null) is always allowed, so a damaged document can be repaired.
    const set = Object.fromEntries(Object.entries(op.patch).filter(([, value]) => value !== null));
    checkOverrides(component, op.id, set);
  }
  const { next, undo, changed } = patchRecord(node.props, op.patch);
  const inverse: SetPropsOp = { t: 'setProps', id: op.id, patch: undo };
  if (!changed) return { doc, inverse };
  return { doc: replaceNode(doc, { ...node, props: next }), inverse };
}

function setEvent(doc: CanvasDocument, op: SetEventOp): ApplyResult {
  const node = getNode(doc, op.id);
  if (op.handler !== null) checkEvent(op.event, op.handler, `setEvent ${op.id}`);
  const { next, undo, changed } = patchRecord(node.events ?? {}, { [op.event]: op.handler });
  const inverse: SetEventOp = {
    t: 'setEvent',
    id: op.id,
    event: op.event,
    handler: undo[op.event] as string | null,
  };
  if (!changed) return { doc, inverse };
  return { doc: replaceNode(doc, setOptional(node, 'events', next)), inverse };
}

function setMeta(doc: CanvasDocument, op: SetMetaOp): ApplyResult {
  const node = getNode(doc, op.id);
  const { next, undo, changed } = patchRecord(node.meta ?? {}, op.patch);
  const inverse: SetMetaOp = { t: 'setMeta', id: op.id, patch: undo };
  if (!changed) return { doc, inverse };
  return { doc: replaceNode(doc, setOptional(node, 'meta', next)), inverse };
}

const usagesText = (usages: readonly { nodeId: NodeId; path: string[] }[]): string =>
  usages.map((u) => `${u.nodeId}.${u.path.join('.')}`).join(', ');

/** INVALID_TOKEN_NAME or TOKEN_NAME_COLLISION for a name a token is about to take. */
function checkNewTokenName(doc: CanvasDocument, name: string, except?: string): void {
  if (!isValidTokenName(name)) {
    throw new OpError(
      'INVALID_TOKEN_NAME',
      `token name ${JSON.stringify(name)} must be lowercase letters and digits joined by . or - (at most ${TOKEN_NAME_MAX} characters)`,
    );
  }
  const clash = tokenNameClash(doc.tokens, name, except);
  if (clash !== undefined) {
    throw new OpError(
      'TOKEN_NAME_COLLISION',
      `tokens ${JSON.stringify(clash)} and ${JSON.stringify(name)} both become ${tokenVarName(name)}`,
    );
  }
}

/** A token's type, with the unit for a number: `color`, `number px`, `number none`, `string`. */
const tokenKindText = (token: TokenValue): string =>
  token.type === 'number' ? `number ${token.unit}` : token.type;

function setToken(doc: CanvasDocument, op: SetTokenOp): ApplyResult {
  const previous = lookup(doc.tokens, op.name) ?? null;
  if (op.value === null) {
    if (previous === null) throw new OpError('TOKEN_NOT_FOUND', `token ${op.name} not found`);
    const usages = tokenUsages(doc, op.name);
    if (usages.length > 0) {
      throw new OpError('TOKEN_IN_USE', `token ${op.name} is used by ${usagesText(usages)}`);
    }
  } else if (previous === null) {
    checkNewTokenName(doc, op.name);
  } else if (tokenKindText(previous) !== tokenKindText(op.value)) {
    // A px token in a unitless field (or the reverse) makes wrong CSS, so the unit stays too.
    const usages = tokenUsages(doc, op.name);
    if (usages.length > 0) {
      throw new OpError(
        'TOKEN_TYPE_IN_USE',
        `token ${op.name} stays ${tokenKindText(previous)} while used by ${usagesText(usages)}`,
      );
    }
  }
  const inverse: SetTokenOp = { t: 'setToken', name: op.name, value: previous };
  if (sameJson(previous, op.value)) return { doc, inverse };
  const tokens =
    op.value === null ? omit(doc.tokens, op.name) : { ...doc.tokens, [op.name]: op.value };
  return { doc: { ...doc, tokens }, inverse };
}

/**
 * Pins, re-pins or (ref null) unpins a pack. INVALID_PACK_REF for a bad id or
 * ref, PACK_IN_USE when unpinning a pack an instance uses. Unpinning the last
 * pack removes `packs`; unpinning a pack that is not pinned changes nothing.
 */
function setPack(doc: CanvasDocument, op: SetPackOp): ApplyResult {
  const idProblem = packIdProblem(op.id);
  if (idProblem !== undefined) throw new OpError('INVALID_PACK_REF', idProblem);
  if (op.ref !== null) {
    const problems = packRefProblems(op.ref);
    if (problems.length > 0) {
      throw new OpError(
        'INVALID_PACK_REF',
        `pack ${op.id}: ${problems.map((p) => p.message).join('; ')}`,
      );
    }
  }
  const packs = doc.packs ?? {};
  const previous = lookup(packs, op.id) ?? null;
  const inverse: SetPackOp = { t: 'setPack', id: op.id, ref: previous };
  if (sameJson(previous, op.ref)) return { doc, inverse };
  if (op.ref === null) {
    const usages = packUsages(doc, op.id);
    if (usages.length > 0) {
      const shown = usages.slice(0, 5).join(', ');
      const more = usages.length > 5 ? ` and ${usages.length - 5} more` : '';
      throw new OpError('PACK_IN_USE', `pack ${op.id} is used by ${shown}${more}`);
    }
    const rest = omit(packs, op.id);
    const next = Object.keys(rest).length === 0 ? omit(doc, 'packs') : { ...doc, packs: rest };
    return { doc: next, inverse };
  }
  return { doc: { ...doc, packs: { ...packs, [op.id]: op.ref } }, inverse };
}

/**
 * Moves token `from` to `to` (same value) and rewrites every reference to it
 * (style, responsive, states, variant styles, layout and props of every
 * node). TOKEN_NOT_FOUND without `from`, DUPLICATE_NAME when `to` exists,
 * INVALID_TOKEN_NAME / TOKEN_NAME_COLLISION for a `to` that breaks the name
 * rules; the same name changes nothing.
 */
function renameToken(doc: CanvasDocument, op: RenameTokenOp): ApplyResult {
  const value = lookup(doc.tokens, op.from);
  if (value === undefined) throw new OpError('TOKEN_NOT_FOUND', `token ${op.from} not found`);
  const inverse: RenameTokenOp = { t: 'renameToken', from: op.to, to: op.from };
  if (op.from === op.to) return { doc, inverse };
  if (Object.hasOwn(doc.tokens, op.to)) {
    throw new OpError('DUPLICATE_NAME', `token ${op.to} already exists`);
  }
  checkNewTokenName(doc, op.to, op.from);
  let nodes = doc.nodes;
  for (const node of Object.values(doc.nodes)) {
    const renamed = renameNodeTokenRefs(node, op.from, op.to);
    if (renamed === node) continue;
    if (nodes === doc.nodes) nodes = { ...doc.nodes };
    nodes[node.id] = renamed;
  }
  const tokens = { ...omit(doc.tokens, op.from), [op.to]: value };
  return { doc: { ...doc, nodes, tokens }, inverse };
}

function addPage(doc: CanvasDocument, op: AddPageOp): ApplyResult {
  if (Object.hasOwn(doc.pages, op.page.id)) {
    throw new OpError('DUPLICATE_ID', `page id ${op.page.id} already exists`);
  }
  const root = op.nodes[0] as CanvasNode;
  if (root.id !== op.page.root) {
    throw new OpError('INVALID_OP', `nodes[0] is ${root.id}, page root is ${op.page.root}`);
  }
  checkNewSubtree(doc, op.nodes);
  checkVariantStyles(undefined, op.nodes);
  const nodes = { ...doc.nodes };
  for (const node of op.nodes) nodes[node.id] = node;
  return {
    doc: { ...doc, pages: { ...doc.pages, [op.page.id]: op.page }, nodes },
    inverse: { t: 'removePage', id: op.page.id },
  };
}

function removePage(doc: CanvasDocument, op: RemovePageOp): ApplyResult {
  const page = lookup(doc.pages, op.id);
  if (page === undefined) throw new OpError('INVALID_OP', `page ${op.id} does not exist`);
  const subtree = collectSubtree(doc, page.root);
  const nodes = { ...doc.nodes };
  for (const node of subtree) delete nodes[node.id];
  return {
    doc: { ...doc, pages: omit(doc.pages, op.id), nodes },
    inverse: { t: 'addPage', page, nodes: subtree },
  };
}

/**
 * Checks a component's props against its tree (`tree` maps every node of the
 * tree by id): names are unique JS identifiers, each target is a node of the
 * tree, the field fits that node (text only on a text node), and no two props
 * share a target. INVALID_OP otherwise.
 */
function checkComponentProps(
  props: readonly ComponentPropDef[],
  tree: ReadonlyMap<NodeId, CanvasNode>,
  where: string,
): void {
  const names = new Set<string>();
  const targets = new Set<string>();
  for (const { name, target } of props) {
    if (!isValidPropName(name)) {
      throw new OpError('INVALID_OP', `${where}: prop name ${JSON.stringify(name)} is not valid`);
    }
    if (names.has(name)) throw new OpError('INVALID_OP', `${where}: prop ${name} appears twice`);
    names.add(name);
    const node = tree.get(target.node);
    if (node === undefined) {
      throw new OpError('INVALID_OP', `${where}: prop ${name} targets ${target.node} outside it`);
    }
    if (!fieldFits(node, target.field)) {
      throw new OpError(
        'INVALID_OP',
        `${where}: ${target.node} (${node.kind}) has no ${target.field}`,
      );
    }
    const key = JSON.stringify([target.node, target.field]);
    if (targets.has(key)) {
      throw new OpError('INVALID_OP', `${where}: two props target ${target.node} ${target.field}`);
    }
    targets.add(key);
  }
}

function addComponent(doc: CanvasDocument, op: AddComponentOp): ApplyResult {
  const { component } = op;
  if (Object.hasOwn(doc.components, component.id)) {
    throw new OpError('DUPLICATE_ID', `component id ${component.id} already exists`);
  }
  const root = op.nodes[0] as CanvasNode;
  if (root.id !== component.root) {
    throw new OpError('INVALID_OP', `nodes[0] is ${root.id}, component root is ${component.root}`);
  }
  checkComponentName(doc, component.id, component.name);
  checkNewSubtree(doc, op.nodes, component);
  const tree = new Map(op.nodes.map((node) => [node.id, node]));
  checkComponentProps(component.props, tree, `component ${component.id}`);
  checkVariantDefs(component.variants ?? [], component.props, `component ${component.id}`);
  checkVariantStyles(component.variants ?? [], op.nodes);
  const nodes = { ...doc.nodes };
  for (const node of op.nodes) nodes[node.id] = node;
  // An empty axis list is not stored.
  const stored = component.variants?.length === 0 ? omit(component, 'variants') : component;
  const next = { ...doc, components: { ...doc.components, [component.id]: stored }, nodes };
  if (hasLocalInstance(op.nodes)) checkNoNewCycle(next, component.id, op.nodes);
  return { doc: next, inverse: { t: 'removeComponent', id: component.id } };
}

/**
 * INVALID_OP for a name that is not PascalCase, DUPLICATE_NAME if another
 * component has it, ignoring case.
 */
function checkComponentName(doc: CanvasDocument, id: string, name: string): void {
  if (!isComponentName(name)) {
    throw new OpError('INVALID_OP', `component name ${JSON.stringify(name)} is not PascalCase`);
  }
  const clash = componentNamedLike(doc, name, id);
  if (clash !== undefined) {
    throw new OpError('DUPLICATE_NAME', `component ${clash.id} is already named ${clash.name}`);
  }
}

function getComponent(doc: CanvasDocument, id: string): ComponentDef {
  const component = lookup(doc.components, id);
  if (component === undefined) throw new OpError('INVALID_OP', `component ${id} does not exist`);
  return component;
}

function removeComponent(doc: CanvasDocument, op: RemoveComponentOp): ApplyResult {
  const component = getComponent(doc, op.id);
  const instances = findInstances(doc, op.id);
  if (instances.length > 0) {
    const shown = instances.slice(0, 5).join(', ');
    const more = instances.length > 5 ? ` and ${instances.length - 5} more` : '';
    throw new OpError('COMPONENT_IN_USE', `component ${op.id} has instances ${shown}${more}`);
  }
  const subtree = collectSubtree(doc, component.root);
  const nodes = { ...doc.nodes };
  for (const node of subtree) delete nodes[node.id];
  return {
    doc: { ...doc, components: omit(doc.components, op.id), nodes },
    inverse: { t: 'addComponent', component, nodes: subtree },
  };
}

/**
 * Changes a component's name, props and/or variant axes. A prop that stops
 * being exposed is also removed from every instance that overrode it; an
 * axis or option that goes away also goes from the variantStyles of the
 * component's nodes and from the instances that chose it (changing only a
 * default removes nothing). Then `variantStyles` (per node of the tree, null
 * deletes) and `instanceProps` (per-instance setProps patches, null deletes)
 * are applied. The inverse carries what to put back in its own
 * `variantStyles` and `instanceProps`, so one op undoes the definition, the
 * nodes and the instances.
 */
function setComponent(doc: CanvasDocument, op: SetComponentOp): ApplyResult {
  const component = getComponent(doc, op.id);
  if (op.patch.name !== undefined) checkComponentName(doc, op.id, op.patch.name);
  const changesShape =
    op.patch.props !== undefined ||
    op.patch.variants !== undefined ||
    op.variantStyles !== undefined;
  const subtree = changesShape ? collectSubtree(doc, component.root) : [];
  const tree = new Map(subtree.map((node) => [node.id, node]));
  if (op.patch.props !== undefined) {
    checkComponentProps(op.patch.props, tree, `setComponent ${op.id}`);
  }
  const undo: SetComponentOp['patch'] = {};
  const next: ComponentDef = { ...component };
  if (op.patch.name !== undefined) {
    undo.name = component.name;
    next.name = op.patch.name;
  }
  if (op.patch.props !== undefined) {
    undo.props = component.props;
    next.props = op.patch.props;
  }
  if (op.patch.variants !== undefined) {
    undo.variants = component.variants ?? [];
    if (op.patch.variants.length === 0) delete next.variants;
    else next.variants = op.patch.variants;
  }
  const variants = next.variants ?? [];
  if (op.patch.props !== undefined || op.patch.variants !== undefined) {
    checkVariantDefs(variants, next.props, `setComponent ${op.id}`);
  }

  // Node variant styles after the op ({} for none), for every node whose styles may change.
  const finalStyles = new Map<NodeId, VariantStyles>();
  if (op.patch.variants !== undefined) {
    for (const node of subtree) {
      if (node.variantStyles === undefined) continue;
      const kept = prunedVariantStyles(node.variantStyles, variants);
      if (!sameJson(kept, node.variantStyles)) finalStyles.set(node.id, kept);
    }
  }
  for (const [id, styles] of Object.entries(op.variantStyles ?? {})) {
    if (!tree.has(id)) {
      throw new OpError('INVALID_OP', `variantStyles: ${id} is not in component ${op.id}`);
    }
    for (const [axis, options] of Object.entries(styles ?? {})) {
      for (const [option, style] of Object.entries(options)) {
        checkTokens(doc, style, `setComponent ${op.id} variantStyles ${id}.${axis}.${option}`);
      }
    }
    finalStyles.set(id, styles === null ? {} : prunedVariantStyles(styles));
  }
  if (op.patch.variants !== undefined || op.variantStyles !== undefined) {
    checkVariantStyles(
      variants,
      subtree.map((node) => {
        const styles = finalStyles.get(node.id) ?? node.variantStyles;
        return {
          id: node.id,
          variantStyles: styles === undefined || isEmpty(styles) ? undefined : styles,
        };
      }),
    );
  }

  // Instance props after the op, for every instance whose props change.
  const finalProps = new Map<NodeId, Record<string, unknown>>();
  if (op.patch.props !== undefined || op.patch.variants !== undefined) {
    const kept = new Set(next.props.map((prop) => prop.name));
    const axes = new Map(variants.map((axis) => [axis.name, axis]));
    // An axis that goes away takes its values with it, even when a new
    // exposed prop has its name: the old option is not that prop's value.
    const gone = new Set(
      (component.variants ?? []).map((axis) => axis.name).filter((name) => !axes.has(name)),
    );
    const keeps = ([key, value]: [string, unknown]): boolean => {
      const axis = axes.get(key);
      if (axis !== undefined) return isVariantValue(axis, value);
      return kept.has(key) && !gone.has(key);
    };
    for (const id of findInstances(doc, op.id)) {
      const props = (doc.nodes[id] as CanvasNode).props;
      const stripped = Object.fromEntries(Object.entries(props).filter(keeps));
      if (Object.keys(stripped).length !== Object.keys(props).length) finalProps.set(id, stripped);
    }
  }
  for (const [id, patch] of Object.entries(op.instanceProps ?? {})) {
    const node = lookup(doc.nodes, id);
    if (node === undefined || localComponentOf(node) !== op.id) {
      throw new OpError('INVALID_OP', `instanceProps: ${id} is not an instance of ${op.id}`);
    }
    checkTokens(doc, patch, `setComponent ${op.id} instanceProps ${id}`);
    checkSamples(patch, `setComponent ${op.id} instanceProps ${id}`);
    const result = patchRecord(finalProps.get(id) ?? node.props, patch);
    checkOverrides(next, id, result.next);
    finalProps.set(id, result.next);
  }

  const nodes = finalProps.size > 0 || finalStyles.size > 0 ? { ...doc.nodes } : doc.nodes;
  const undoStyles: Record<NodeId, VariantStyles | null> = {};
  for (const [id, styles] of finalStyles) {
    const node = doc.nodes[id] as CanvasNode;
    const after = isEmpty(styles) ? undefined : styles;
    if (sameJson(node.variantStyles, after)) continue;
    undoStyles[id] = node.variantStyles ?? null;
    nodes[id] = setOptional(node, 'variantStyles', styles);
  }
  const undoInstances: Record<NodeId, Record<string, unknown>> = {};
  for (const [id, props] of finalProps) {
    const before = (doc.nodes[id] as CanvasNode).props;
    const back: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(before), ...Object.keys(props)])) {
      if (!sameJson(before[key], props[key]))
        back[key] = Object.hasOwn(before, key) ? before[key] : null;
    }
    if (isEmpty(back)) continue;
    undoInstances[id] = back;
    nodes[id] = { ...(doc.nodes[id] as CanvasNode), props };
  }
  const inverse: SetComponentOp = {
    t: 'setComponent',
    id: op.id,
    patch: undo,
    ...(isEmpty(undoStyles) ? {} : { variantStyles: undoStyles }),
    ...(isEmpty(undoInstances) ? {} : { instanceProps: undoInstances }),
  };
  if (sameJson(component, next) && isEmpty(undoInstances) && isEmpty(undoStyles)) {
    return { doc, inverse };
  }
  return { doc: { ...doc, components: { ...doc.components, [op.id]: next }, nodes }, inverse };
}
