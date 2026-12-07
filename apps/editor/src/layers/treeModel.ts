// The layer panel's pure parts: the visible rows of a page's node tree, and
// where a dragged row would land. LayersPanel only wires them to the DOM.
import type { CanvasDocument, NodeId } from '@linkly/ir';

/** Every row is this tall, so a row's position is its index × ROW_HEIGHT. */
export const ROW_HEIGHT = 28;
/** Rows kept in the DOM above and below the visible ones. */
export const OVERSCAN = 10;
/** Indentation per tree level, in px. */
export const INDENT = 12;

export interface LayerRow {
  id: NodeId;
  /** 0 for the page root's children. */
  depth: number;
  parentId: NodeId;
  /** Position among the parent's children. */
  index: number;
  /** How many children the parent has (aria-setsize). */
  siblingCount: number;
  childCount: number;
  /** True when the node has children and they are shown. */
  expanded: boolean;
  /** The root's own row (a component original's): its parentId is itself. */
  root?: true;
}

/**
 * The rows the layer panel shows, depth first: the root's children and,
 * under every node not in `collapsed`, its children. The root itself is a
 * row only with `rootRow` (a component original, whose root can be edited);
 * its children then start at depth 1. Ids missing from `doc.nodes` and nodes
 * already visited (a broken document with a cycle) are skipped.
 */
export function flattenTree(
  doc: CanvasDocument,
  rootId: NodeId,
  collapsed: ReadonlySet<NodeId>,
  { rootRow = false }: { rootRow?: boolean } = {},
): LayerRow[] {
  const rows: LayerRow[] = [];
  const root = doc.nodes[rootId];
  if (root === undefined) return rows;
  const seen = new Set<NodeId>([rootId]);
  if (rootRow) {
    const expanded = root.children.length > 0 && !collapsed.has(rootId);
    rows.push({
      id: rootId,
      depth: 0,
      parentId: rootId,
      index: 0,
      siblingCount: 1,
      childCount: root.children.length,
      expanded,
      root: true,
    });
    if (!expanded) return rows;
  }
  // An explicit stack, so a very deep tree cannot overflow the call stack.
  const stack: { parentId: NodeId; children: readonly NodeId[]; next: number; depth: number }[] = [
    { parentId: rootId, children: root.children, next: 0, depth: rootRow ? 1 : 0 },
  ];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;
    if (frame.next >= frame.children.length) {
      stack.pop();
      continue;
    }
    const index = frame.next++;
    const id = frame.children[index]!;
    const node = doc.nodes[id];
    if (node === undefined || seen.has(id)) continue;
    seen.add(id);
    const childCount = node.children.length;
    const expanded = childCount > 0 && !collapsed.has(id);
    rows.push({
      id,
      depth: frame.depth,
      parentId: frame.parentId,
      index,
      siblingCount: frame.children.length,
      childCount,
      expanded,
    });
    if (expanded)
      stack.push({ parentId: id, children: node.children, next: 0, depth: frame.depth + 1 });
  }
  return rows;
}

/** Where a drop shows: a line at `top` indented to `depth`, or a box around row `row`. */
export type DropMarker =
  { kind: 'line'; top: number; depth: number } | { kind: 'inside'; row: number };

export type LayerDrop =
  /** Dispatch `move { id, parent, index }` (index counted after the node leaves its old place). */
  | { kind: 'move'; parent: NodeId; index: number; marker: DropMarker }
  /** Into the dragged node itself or one of its descendants. */
  | { kind: 'forbidden' }
  /** Nowhere to drop, or the node would stay where it is. */
  | { kind: 'none' };

export interface LayerDropOptions {
  /** O(1) parent lookup over the whole document (the editor store's getParent). */
  getParent: (id: NodeId) => NodeId | undefined;
  /** False for nodes that cannot hold children (layout none). */
  canContain: (id: NodeId) => boolean;
  rowHeight?: number;
}

const NONE: LayerDrop = { kind: 'none' };

/** True when `id` is `ancestor` or below it. */
function isSelfOrDescendant(
  id: NodeId,
  ancestor: NodeId,
  getParent: (id: NodeId) => NodeId | undefined,
): boolean {
  let current: NodeId | undefined = id;
  // Bounded walk: a broken parent index with a cycle must not hang the drag.
  for (let steps = 0; current !== undefined && steps < 10_000; steps++) {
    if (current === ancestor) return true;
    current = getParent(current);
  }
  return false;
}

/**
 * Where `draggedId` lands when released at `pointerY` (px from the top of the
 * first row). Over a row: the top quarter drops before it, the bottom quarter
 * after it (into it as the first child when its children are shown), the
 * middle half into it as the last child — or, for a node that cannot hold
 * children, before/after by halves. Below the last row: the end of the page root.
 */
export function computeLayerDrop(
  rows: readonly LayerRow[],
  draggedId: NodeId,
  pointerY: number,
  { getParent, canContain, rowHeight = ROW_HEIGHT }: LayerDropOptions,
): LayerDrop {
  const first = rows[0];
  if (first === undefined || !Number.isFinite(pointerY)) return NONE;
  const dragged = rows.find((row) => row.id === draggedId);
  // The root stays where it is.
  if (dragged === undefined || dragged.root) return NONE;

  let parent: NodeId;
  let rawIndex: number;
  let marker: DropMarker;
  const rowIndex = Math.floor(Math.max(0, pointerY) / rowHeight);
  const target = rows[rowIndex];

  if (target === undefined) {
    // Below every row: the end of the root (the root row's node when it has one).
    if (first.root && !canContain(first.id)) return NONE;
    parent = first.root ? first.id : first.parentId;
    rawIndex = first.root ? first.childCount : first.siblingCount;
    marker = { kind: 'line', top: rows.length * rowHeight, depth: first.root ? 1 : 0 };
  } else if (target.root) {
    // Nothing goes beside the root: into it, at its start from its bottom edge.
    if (!canContain(target.id)) return NONE;
    const top = rowIndex * rowHeight;
    const fraction = (Math.max(0, pointerY) - top) / rowHeight;
    parent = target.id;
    if (target.expanded && fraction >= 0.75) {
      rawIndex = 0;
      marker = { kind: 'line', top: top + rowHeight, depth: target.depth + 1 };
    } else {
      rawIndex = target.childCount;
      marker = { kind: 'inside', row: rowIndex };
    }
  } else {
    if (isSelfOrDescendant(target.id, draggedId, getParent)) return { kind: 'forbidden' };
    const offset = Math.max(0, pointerY) - rowIndex * rowHeight;
    const fraction = offset / rowHeight;
    const container = canContain(target.id);
    const zone = container
      ? fraction < 0.25
        ? 'before'
        : fraction >= 0.75
          ? 'after'
          : 'inside'
      : fraction < 0.5
        ? 'before'
        : 'after';
    const top = rowIndex * rowHeight;
    if (zone === 'before') {
      parent = target.parentId;
      rawIndex = target.index;
      marker = { kind: 'line', top, depth: target.depth };
    } else if (zone === 'inside') {
      parent = target.id;
      rawIndex = target.childCount;
      marker = { kind: 'inside', row: rowIndex };
    } else if (target.expanded && container) {
      // Its first child is the next row, so "after" reads as "above that child".
      parent = target.id;
      rawIndex = 0;
      marker = { kind: 'line', top: top + rowHeight, depth: target.depth + 1 };
    } else {
      parent = target.parentId;
      rawIndex = target.index + 1;
      marker = { kind: 'line', top: top + rowHeight, depth: target.depth };
    }
  }

  // `move` counts the index after the node is taken out of its old parent.
  let index = rawIndex;
  if (dragged.parentId === parent) {
    if (dragged.index < rawIndex) index -= 1;
    if (index === dragged.index) return NONE;
  }
  return { kind: 'move', parent, index, marker };
}

/** The [start, end) row range to keep in the DOM for this scroll position. */
export function visibleRange(
  rowCount: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight = ROW_HEIGHT,
  overscan = OVERSCAN,
): { start: number; end: number } {
  if (rowCount <= 0) return { start: 0, end: 0 };
  const top = Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);
  const height = Math.max(0, Number.isFinite(viewportHeight) ? viewportHeight : 0);
  const firstVisible = Math.floor(top / rowHeight);
  const lastVisible = Math.ceil((top + height) / rowHeight);
  return {
    start: Math.min(rowCount, Math.max(0, firstVisible - overscan)),
    end: Math.min(rowCount, lastVisible + overscan),
  };
}
