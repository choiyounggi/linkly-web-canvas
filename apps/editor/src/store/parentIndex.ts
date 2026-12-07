// nodeId → parentId, kept next to the document so a parent lookup is O(1)
// instead of findParent's scan over every node.
import type { CanvasDocument, NodeId, Op } from '@linkly/ir';

export type ParentIndex = Map<NodeId, NodeId>;

/** Every child id in `doc` mapped to its parent; roots have no entry. */
export function buildParentIndex(doc: CanvasDocument): ParentIndex {
  const index: ParentIndex = new Map();
  for (const node of Object.values(doc.nodes)) {
    for (const child of node.children) index.set(child, node.id);
  }
  return index;
}

/**
 * Updates `index` for one applied op. `inverse` is the op applyOp returned
 * for it: a remove's inverse carries the removed subtree, a removePage's or
 * removeComponent's the tree's nodes, so the index never needs the document
 * from before the op.
 */
export function updateParentIndex(index: ParentIndex, op: Op, inverse: Op): void {
  switch (op.t) {
    case 'insert':
    case 'addPage':
    case 'addComponent': {
      for (const node of op.nodes) {
        for (const child of node.children) index.set(child, node.id);
      }
      const root = op.nodes[0];
      if (op.t === 'insert' && root !== undefined) index.set(root.id, op.parent);
      return;
    }
    case 'remove':
    case 'removePage':
    case 'removeComponent':
      if (inverse.t === 'insert' || inverse.t === 'addPage' || inverse.t === 'addComponent') {
        for (const node of inverse.nodes) index.delete(node.id);
      }
      return;
    case 'move':
      index.set(op.id, op.parent);
      return;
    default:
      return;
  }
}

/**
 * Updates `index` for ops applied in order, given the inverses applyOps
 * returned (already reversed, so ops[i] pairs with inverses[n - 1 - i]).
 */
export function updateParentIndexForOps(
  index: ParentIndex,
  ops: readonly Op[],
  inverses: readonly Op[],
): void {
  if (ops.length !== inverses.length) {
    throw new Error(`${ops.length} ops but ${inverses.length} inverses`);
  }
  ops.forEach((op, i) => {
    updateParentIndex(index, op, inverses[ops.length - 1 - i] as Op);
  });
}
