// Pure geometry for the canvas overlay. Every point and rect here is in iframe
// document coordinates (CSS px, the runtime's `rects`), never screen px.
import type { Rect } from '@linkly/canvas-runtime/protocol';
import type { CanvasDocument, CanvasNode, Layout, NodeId } from '@linkly/ir';
import { isEffectivelyLocked } from '../model/nodeModel';

export interface Point {
  x: number;
  y: number;
}

type GetParent = (id: NodeId) => NodeId | undefined;
type Rects = Readonly<Record<NodeId, Rect>>;

export const rectContains = (rect: Rect, point: Point): boolean =>
  point.x >= rect.x &&
  point.x <= rect.x + rect.width &&
  point.y >= rect.y &&
  point.y <= rect.y + rect.height;

export const rectsIntersect = (a: Rect, b: Rect): boolean =>
  a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;

/** The rect spanned by two corners, in any order. */
export const rectFromPoints = (a: Point, b: Point): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
});

/** The smallest rect holding all of `rects`; null for none. */
export function unionRect(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The deepest drawn node under `point` that `accept` takes, later siblings
 * first (they are painted on top). A hidden node and its subtree are skipped;
 * `descend` false skips a node's children. Children are searched even when
 * their parent's rect misses the point: a free child may sit outside it.
 */
function deepestAt(
  doc: CanvasDocument,
  id: NodeId,
  rects: Rects,
  point: Point,
  accept: (node: CanvasNode) => boolean,
  descend: (node: CanvasNode) => boolean,
): NodeId | null {
  const node = doc.nodes[id];
  if (node === undefined || node.meta?.hidden === true) return null;
  if (descend(node)) {
    for (let i = node.children.length - 1; i >= 0; i--) {
      const found = deepestAt(doc, node.children[i] as NodeId, rects, point, accept, descend);
      if (found !== null) return found;
    }
  }
  const rect = rects[id];
  return rect !== undefined && rectContains(rect, point) && accept(node) ? id : null;
}

/**
 * The node a click at `point` selects: the deepest drawn node there, later
 * siblings first. Hidden nodes and nodes without a rect are skipped. A locked
 * node (or one inside a locked node) gives its nearest unlocked ancestor. The
 * root is returned only when `rootSelectable` (a component's original); a
 * page root never is: null means empty canvas.
 */
export function hitTestRects(
  doc: CanvasDocument,
  rootId: NodeId,
  rects: Rects,
  point: Point,
  getParent: GetParent,
  rootSelectable = false,
): NodeId | null {
  let hit = deepestAt(
    doc,
    rootId,
    rects,
    point,
    () => true,
    () => true,
  );
  while (hit !== null && hit !== rootId && isEffectivelyLocked(doc.nodes, getParent, hit)) {
    hit = getParent(hit) ?? null;
  }
  return hit === rootId && !rootSelectable ? null : hit;
}

/** Can hold children on the canvas: any layout but none. */
export const isContainer = (node: CanvasNode): boolean => node.layout.mode !== 'none';

/**
 * Where something dropped (or a marquee started) at `point` goes: the deepest
 * container there that is neither hidden nor locked, else the page root.
 */
export function findDropContainer(
  doc: CanvasDocument,
  rootId: NodeId,
  rects: Rects,
  point: Point,
  getParent: GetParent,
): NodeId {
  const found = deepestAt(
    doc,
    rootId,
    rects,
    point,
    (node) => isContainer(node) && !isEffectivelyLocked(doc.nodes, getParent, node.id),
    (node) => !isEffectivelyLocked(doc.nodes, getParent, node.id),
  );
  return found ?? rootId;
}

/** Children of `containerId` the marquee touches, skipping locked and hidden ones. */
export function marqueeSelection(
  doc: CanvasDocument,
  containerId: NodeId,
  rects: Rects,
  marquee: Rect,
  getParent: GetParent,
): NodeId[] {
  const container = doc.nodes[containerId];
  if (container === undefined) return [];
  return container.children.filter((id) => {
    const node = doc.nodes[id];
    const rect = rects[id];
    return (
      node !== undefined &&
      node.meta?.hidden !== true &&
      rect !== undefined &&
      rectsIntersect(rect, marquee) &&
      !isEffectivelyLocked(doc.nodes, getParent, id)
    );
  });
}

const center = (rect: Rect): Point => ({
  x: rect.x + rect.width / 2,
  y: rect.y + rect.height / 2,
});

/** 0 inside the rect, else the distance to its nearest edge. */
const distanceToRect = (rect: Rect, point: Point): number => {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height));
  return Math.hypot(dx, dy);
};

/** Index (into childRects) of the child nearest the point; null when none has a rect. */
function nearestChild(childRects: readonly (Rect | undefined)[], point: Point): number | null {
  let best: number | null = null;
  let bestDistance = Infinity;
  let bestCenter = Infinity;
  childRects.forEach((rect, index) => {
    if (rect === undefined) return;
    const distance = distanceToRect(rect, point);
    const c = center(rect);
    const toCenter = Math.hypot(c.x - point.x, c.y - point.y);
    if (distance < bestDistance || (distance === bestDistance && toCenter < bestCenter)) {
      best = index;
      bestDistance = distance;
      bestCenter = toCenter;
    }
  });
  return best;
}

/**
 * The child index a drop at `point` takes in a container with this layout.
 * `childRects` follows the container's children; undefined for undrawn ones.
 * stack: before the first child whose centre on the main axis is past the
 * point; with wrap, before or after the nearest child on the main axis. grid:
 * before or after the nearest child by its x centre. No children → 0.
 */
export function computeInsertionIndex(
  layout: Layout,
  childRects: readonly (Rect | undefined)[],
  point: Point,
): number {
  if (childRects.length === 0) return 0;
  if (layout.mode === 'stack' && !layout.wrap) {
    const axis = layout.direction === 'row' ? 'x' : 'y';
    for (let i = 0; i < childRects.length; i++) {
      const rect = childRects[i];
      if (rect !== undefined && point[axis] < center(rect)[axis]) return i;
    }
    return childRects.length;
  }
  const nearest = nearestChild(childRects, point);
  if (nearest === null) return childRects.length;
  const rect = childRects[nearest] as Rect;
  const axis = layout.mode === 'stack' && layout.direction === 'column' ? 'y' : 'x';
  return point[axis] < center(rect)[axis] ? nearest : nearest + 1;
}

/** A line segment in document px. */
export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Where the insertion line for `index` is drawn. */
export function insertionLine(
  layout: Layout,
  containerRect: Rect,
  childRects: readonly (Rect | undefined)[],
  index: number,
): Segment {
  const drawn = childRects
    .map((rect, i) => ({ rect, i }))
    .filter((item): item is { rect: Rect; i: number } => item.rect !== undefined);
  const before = [...drawn].reverse().find((item) => item.i < index)?.rect;
  const after = drawn.find((item) => item.i >= index)?.rect;
  const left = containerRect.x;
  const right = containerRect.x + containerRect.width;
  const vertical =
    layout.mode === 'grid' || (layout.mode === 'stack' && layout.direction === 'row');
  if (before === undefined && after === undefined) {
    const y = containerRect.y + Math.min(4, containerRect.height / 2);
    return { x1: left, y1: y, x2: right, y2: y };
  }
  if (vertical) {
    const x =
      before && after && layout.mode === 'stack' && !layout.wrap
        ? (before.x + before.width + after.x) / 2
        : after
          ? after.x
          : (before as Rect).x + (before as Rect).width;
    const ref = (after ?? before) as Rect;
    return { x1: x, y1: ref.y, x2: x, y2: ref.y + ref.height };
  }
  const y =
    before && after
      ? (before.y + before.height + after.y) / 2
      : after
        ? after.y
        : (before as Rect).y + (before as Rect).height;
  return { x1: left, y1: y, x2: right, y2: y };
}

/** A snap line: axis 'x' is a vertical line at x = at, from..to on y. */
export interface SnapGuide {
  axis: 'x' | 'y';
  at: number;
  from: number;
  to: number;
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: SnapGuide[];
}

const linesOf = (start: number, size: number): number[] => [start, start + size / 2, start + size];

function snapAxis(
  moving: Rect,
  siblings: readonly Rect[],
  threshold: number,
  axis: 'x' | 'y',
): { delta: number; guide: SnapGuide } | null {
  const pos = axis === 'x' ? 'x' : 'y';
  const size = axis === 'x' ? 'width' : 'height';
  const other = axis === 'x' ? 'y' : 'x';
  const otherSize = axis === 'x' ? 'height' : 'width';
  let best: { delta: number; at: number; sibling: Rect } | null = null;
  for (const sibling of siblings) {
    for (const target of linesOf(sibling[pos], sibling[size])) {
      for (const line of linesOf(moving[pos], moving[size])) {
        const delta = target - line;
        if (
          Math.abs(delta) <= threshold &&
          (best === null || Math.abs(delta) < Math.abs(best.delta))
        ) {
          best = { delta, at: target, sibling };
        }
      }
    }
  }
  if (best === null) return null;
  const from = Math.min(moving[other], best.sibling[other]);
  const to = Math.max(
    moving[other] + moving[otherSize],
    best.sibling[other] + best.sibling[otherSize],
  );
  return { delta: best.delta, guide: { axis, at: best.at, from, to } };
}

/**
 * Pulls `moving` onto a sibling's left, centre or right line (top, middle or
 * bottom vertically) when one of its own lines is within `threshold` px. Each
 * axis snaps to its nearest line on its own. No siblings → no change.
 */
export function computeSnap(
  moving: Rect,
  siblings: readonly Rect[],
  threshold: number,
): SnapResult {
  const x = snapAxis(moving, siblings, threshold, 'x');
  const y = snapAxis(moving, siblings, threshold, 'y');
  return {
    dx: x?.delta ?? 0,
    dy: y?.delta ?? 0,
    guides: [x?.guide, y?.guide].filter((guide): guide is SnapGuide => guide !== undefined),
  };
}

export type ResizeHandle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
export const RESIZE_HANDLES: readonly ResizeHandle[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];

export interface ResizeOptions {
  /** Keep width / height as in startRect. */
  keepAspect: boolean;
  /** Smallest width and height. */
  min: number;
}

/**
 * The rect after dragging `handle` by `delta` from `startRect`. The opposite
 * edge (or corner) stays put; width and height are whole px, at least `min`.
 * With keepAspect a corner follows whichever side changed more, and an edge
 * handle sizes the other side from it (top or left stays put).
 */
export function computeResize(
  startRect: Rect,
  handle: ResizeHandle,
  delta: Point,
  { keepAspect, min }: ResizeOptions,
): Rect {
  const west = handle.includes('w');
  const east = handle.includes('e');
  const north = handle.includes('n');
  const south = handle.includes('s');
  let width = startRect.width + (east ? delta.x : west ? -delta.x : 0);
  let height = startRect.height + (south ? delta.y : north ? -delta.y : 0);

  if (keepAspect && startRect.width > 0 && startRect.height > 0) {
    const ratio = startRect.width / startRect.height;
    const horizontal = east || west;
    const vertical = north || south;
    if (horizontal && vertical) {
      const scale = Math.max(width / startRect.width, height / startRect.height);
      width = startRect.width * scale;
      height = startRect.height * scale;
    } else if (horizontal) {
      height = width / ratio;
    } else {
      width = height * ratio;
    }
    if (width < min) {
      width = min;
      height = min / ratio;
    }
    if (height < min) {
      height = min;
      width = min * ratio;
    }
  }
  width = Math.max(min, Math.round(width));
  height = Math.max(min, Math.round(height));
  const x = west ? startRect.x + startRect.width - width : startRect.x;
  const y = north ? startRect.y + startRect.height - height : startRect.y;
  return { x, y, width, height };
}
