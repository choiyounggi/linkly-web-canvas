// findParent scans every node (O(N)) on remove and move; a parent index is planned for
// the T1.8 store.
import {
  collectSubtree,
  findParent,
  isTokenRef,
  lookup,
  nodeTokenRefs,
  rootIds,
  tokenUsages,
} from './document';
import { OpError } from './errors';
import { opSchema } from './schema';
import type {
  AddPageOp,
  CanvasDocument,
  CanvasNode,
  InsertOp,
  MoveOp,
  NodeId,
  Op,
  RemoveOp,
  RemovePageOp,
  SetEventOp,
  SetLayoutOp,
  SetMetaOp,
  SetPropsOp,
  SetStyleOp,
  SetTextOp,
  SetTokenOp,
  Style,
} from './types';
import { isValidHandlerName } from './validate';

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
    case 'addPage':
      return addPage(doc, op);
    case 'removePage':
      return removePage(doc, op);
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
function setOptional<K extends 'responsive' | 'states' | 'events' | 'meta'>(
  node: CanvasNode,
  key: K,
  value: NonNullable<CanvasNode[K]>,
): CanvasNode {
  return isEmpty(value) ? omit(node, key) : { ...node, [key]: value };
}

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
 * Checks nodes an insert or addPage brings in: ids are new, nodes[0] is the
 * root and every other node is reached from it exactly once, and each node's
 * token, component and handler references resolve.
 */
function checkNewSubtree(doc: CanvasDocument, nodes: readonly CanvasNode[]): void {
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
    if (node.component?.source === 'local' && !Object.hasOwn(doc.components, node.component.id)) {
      throw new OpError('INVALID_OP', `local component ${node.component.id} does not exist`);
    }
    for (const [event, handler] of Object.entries(node.events ?? {})) {
      if (!isValidHandlerName(handler)) {
        throw new OpError('INVALID_OP', `${node.id}.events.${event}: bad handler ${handler}`);
      }
    }
  }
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
  return { doc: withNodes(doc, nodes), inverse: { t: 'remove', id: root.id } };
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
  return {
    doc: withNodes(doc, nodes),
    inverse: { t: 'insert', parent: parent.id, index, nodes: subtree },
  };
}

function move(doc: CanvasDocument, op: MoveOp): ApplyResult {
  getNode(doc, op.id);
  const target = lookup(doc.nodes, op.parent);
  if (target === undefined) throw new OpError('PARENT_NOT_FOUND', `parent ${op.parent} not found`);
  if (rootIds(doc).has(op.id)) {
    throw new OpError('INVALID_OP', `node ${op.id} is a page or component root`);
  }
  if (collectSubtree(doc, op.id).some((n) => n.id === op.parent)) {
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
  return { doc: withNodes(doc, nodes), inverse };
}

function setStyle(doc: CanvasDocument, op: SetStyleOp): ApplyResult {
  if (op.bp !== undefined && op.state !== undefined) {
    throw new OpError('INVALID_OP', 'bp and state cannot be combined in M1');
  }
  const node = getNode(doc, op.id);
  checkTokens(doc, op.patch, `setStyle ${op.id}`);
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

function setLayout(doc: CanvasDocument, op: SetLayoutOp): ApplyResult {
  const node = getNode(doc, op.id);
  checkTokens(doc, op.layout, `setLayout ${op.id}`);
  const inverse: SetLayoutOp = { t: 'setLayout', id: op.id, layout: node.layout };
  if (sameJson(node.layout, op.layout)) return { doc, inverse };
  return { doc: replaceNode(doc, { ...node, layout: op.layout }), inverse };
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
  const { next, undo, changed } = patchRecord(node.props, op.patch);
  const inverse: SetPropsOp = { t: 'setProps', id: op.id, patch: undo };
  if (!changed) return { doc, inverse };
  return { doc: replaceNode(doc, { ...node, props: next }), inverse };
}

function setEvent(doc: CanvasDocument, op: SetEventOp): ApplyResult {
  const node = getNode(doc, op.id);
  if (op.handler !== null && !isValidHandlerName(op.handler)) {
    throw new OpError('INVALID_OP', `handler ${JSON.stringify(op.handler)} is not a JS identifier`);
  }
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

function setToken(doc: CanvasDocument, op: SetTokenOp): ApplyResult {
  const previous = lookup(doc.tokens, op.name) ?? null;
  if (op.value === null) {
    if (previous === null) throw new OpError('TOKEN_NOT_FOUND', `token ${op.name} not found`);
    const usages = tokenUsages(doc, op.name);
    if (usages.length > 0) {
      const where = usages.map((u) => `${u.nodeId}.${u.path.join('.')}`).join(', ');
      throw new OpError('TOKEN_IN_USE', `token ${op.name} is used by ${where}`);
    }
  }
  const inverse: SetTokenOp = { t: 'setToken', name: op.name, value: previous };
  if (sameJson(previous, op.value)) return { doc, inverse };
  const tokens =
    op.value === null ? omit(doc.tokens, op.name) : { ...doc.tokens, [op.name]: op.value };
  return { doc: { ...doc, tokens }, inverse };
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
