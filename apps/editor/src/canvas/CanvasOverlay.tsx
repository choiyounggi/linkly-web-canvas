// The layer over the canvas iframe: selection, hover, marquee, move and resize
// drags, and palette drops. It sits inside the scaled frame, so everything here
// is placed in iframe document px; lines and handles divide by the zoom to stay
// the same size on screen.
import type { Rect } from '@linkly/canvas-runtime/protocol';
import { useDndMonitor, type DragMoveEvent } from '@dnd-kit/core';
import type { Breakpoint, CanvasDocument, NodeId, Op } from '@linkly/ir';
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type RefObject,
} from 'react';
import { useStore } from 'zustand';
import {
  effectiveLayout,
  effectiveStyle,
  isEffectivelyLocked,
  isOutsideFreeParent,
  parentLayoutAt,
  styleOpAt,
} from '../model/nodeModel';
import type { PaletteDragData } from '../palette/Palette';
import {
  selectionStore as defaultSelectionStore,
  type SelectionStore,
} from '../selection/selectionStore';
import { surfaceIn, useEditorStore, useEditorStoreApi } from '../store';
import type { CanvasCommands, GestureSlot } from './canvasCommands';
import type { CanvasStore } from './canvasStore';
import { editableSelection, moveOps } from './editOps';
import {
  computeInsertionIndex,
  computeResize,
  computeSnap,
  findDropContainer,
  hitTestRects,
  insertionLine,
  isContainer,
  marqueeSelection,
  rectFromPoints,
  RESIZE_HANDLES,
  unionRect,
  type Point,
  type ResizeHandle,
  type Segment,
  type SnapGuide,
} from './geometry';
import styles from './CanvasOverlay.module.css';

/** Pointer travel (screen px) before a press becomes a drag. */
export const DRAG_THRESHOLD = 3;
/** Snap distance in screen px. */
export const SNAP_PX = 4;
/** Handle size in screen px. */
export const HANDLE_PX = 8;
/** Below this many screen px on an axis, the middle handles on that axis are hidden. */
export const MID_HANDLE_MIN_PX = 24;

type Rects = Readonly<Record<NodeId, Rect>>;

interface DropTarget {
  parent: NodeId;
  index: number;
  /** For a free parent: where the dropped node's top left goes. */
  x?: number;
  y?: number;
}

type Gesture =
  | { kind: 'press'; start: Point; client: Point; hit: NodeId | null; shift: boolean }
  | { kind: 'marquee'; start: Point; container: NodeId; additive: boolean; base: readonly NodeId[] }
  | {
      kind: 'freeMove';
      start: Point;
      ids: NodeId[];
      origin: Map<NodeId, { x: number; y: number }>;
      startUnion: Rect;
      siblings: Rect[];
      pending: Op[] | null;
    }
  | { kind: 'stackMove'; start: Point; ids: NodeId[]; target: DropTarget | null; startUnion: Rect }
  | {
      kind: 'resize';
      start: Point;
      id: NodeId;
      handle: ResizeHandle;
      startRect: Rect;
      origin: { x: number; y: number };
      free: boolean;
      siblings: Rect[];
      pending: Op[] | null;
    }
  | { kind: 'ignored' };

interface View {
  marquee: Rect | null;
  insertion: Segment | null;
  guides: SnapGuide[];
  /** Size label: the rect it describes. */
  sized: Rect | null;
}

const EMPTY_VIEW: View = { marquee: null, insertion: null, guides: [], sized: null };

/** A scheduled flush, with the API that scheduled it: the two id spaces are separate. */
type FrameHandle = { api: 'animationFrame' | 'timeout'; id: number };

function cancelFrame(handle: FrameHandle): void {
  if (handle.api === 'animationFrame') window.cancelAnimationFrame(handle.id);
  else window.clearTimeout(handle.id);
}

const HANDLE_POS: Record<ResizeHandle, [number, number]> = {
  n: [0.5, 0],
  ne: [1, 0],
  e: [1, 0.5],
  se: [1, 1],
  s: [0.5, 1],
  sw: [0, 1],
  w: [0, 0.5],
  nw: [0, 0],
};

/**
 * The handles drawn for a selection box this big on screen: the corners
 * always; n and s only when it is wide enough, e and w only when tall enough,
 * so a small box is not covered.
 */
export function visibleHandles(screenWidth: number, screenHeight: number): ResizeHandle[] {
  return RESIZE_HANDLES.filter((handle) => {
    if (handle === 'n' || handle === 's') return screenWidth >= MID_HANDLE_MIN_PX;
    if (handle === 'e' || handle === 'w') return screenHeight >= MID_HANDLE_MIN_PX;
    return true;
  });
}

const box = (rect: Rect): CSSProperties => ({
  left: rect.x,
  top: rect.y,
  width: rect.width,
  height: rect.height,
});

/** Rects of `parent`'s children other than `skip`, drawn and not hidden. */
function siblingRects(
  doc: CanvasDocument,
  parent: NodeId,
  skip: ReadonlySet<NodeId>,
  rects: Rects,
) {
  return (doc.nodes[parent]?.children ?? [])
    .filter((id) => !skip.has(id) && doc.nodes[id]?.meta?.hidden !== true)
    .map((id) => rects[id])
    .filter((rect): rect is Rect => rect !== undefined);
}

/**
 * Where something dropped at `point` goes, and the insertion line to show.
 * Null when the container under the point is one of `moving` or inside one,
 * or is no container at all (a component original whose root is a leaf).
 * The container's layout is the one it has at `breakpoint`.
 */
export function dropTargetAt(
  doc: CanvasDocument,
  rootId: NodeId,
  rects: Rects,
  point: Point,
  getParent: (id: NodeId) => NodeId | undefined,
  moving: readonly NodeId[] = [],
  breakpoint: Breakpoint = 'desktop',
): { target: DropTarget; line: Segment | null } | null {
  const parent = findDropContainer(doc, rootId, rects, point, getParent);
  for (const id of moving) {
    for (let at: NodeId | undefined = parent; at !== undefined; at = getParent(at)) {
      if (at === id) return null;
    }
  }
  const node = doc.nodes[parent];
  const containerRect = rects[parent];
  // findDropContainer falls back to the root, which in a component original can be a leaf.
  if (node === undefined || containerRect === undefined || !isContainer(node)) return null;
  const layout = effectiveLayout(node, breakpoint);
  if (layout.mode === 'free') {
    return {
      target: {
        parent,
        index: node.children.length,
        x: Math.round(point.x - containerRect.x),
        y: Math.round(point.y - containerRect.y),
      },
      line: null,
    };
  }
  const childRects = node.children.map((id) => rects[id]);
  const index = computeInsertionIndex(layout, childRects, point);
  return {
    target: { parent, index },
    line: insertionLine(layout, containerRect, childRects, index),
  };
}

export function CanvasOverlay({
  rootId,
  zoom,
  frameRef,
  viewportRef,
  canvasStore,
  commands,
  gesture: gestureSlot,
  editingText,
  selection = defaultSelectionStore,
}: {
  rootId: NodeId;
  zoom: number;
  /** The scaled frame box: client px → document px goes through its bounding rect. */
  frameRef: RefObject<HTMLElement | null>;
  /** The scrolling viewport: a palette drop only counts inside it. */
  viewportRef: RefObject<HTMLElement | null>;
  canvasStore: CanvasStore;
  commands: CanvasCommands;
  gesture: GestureSlot;
  editingText: boolean;
  selection?: SelectionStore;
}) {
  const editor = useEditorStoreApi();
  const doc = useEditorStore((state) => state.doc);
  const getParent = useEditorStore((state) => state.getParent);
  const breakpoint = useEditorStore((state) => state.breakpoint);
  // A component original's root can be clicked and selected; a page root cannot.
  const rootSelectable = useEditorStore(
    (state) => surfaceIn(state.doc, state.surface).kind === 'component',
  );
  const rects = useStore(canvasStore, (state) => state.rects);
  const hitAt = (point: Point): NodeId | null =>
    hitTestRects(editor.getState().doc, rootId, rects, point, getParent, rootSelectable);
  const selected = useStore(selection, (state) => state.selected);
  const hovered = useStore(selection, (state) => state.hovered);
  const [view, setView] = useState<View>(EMPTY_VIEW);
  const gesture = useRef<Gesture | null>(null);
  const frame = useRef<FrameHandle | null>(null);

  const toDoc = (clientX: number, clientY: number): Point => {
    const rect = frameRef.current?.getBoundingClientRect();
    return { x: (clientX - (rect?.left ?? 0)) / zoom, y: (clientY - (rect?.top ?? 0)) / zoom };
  };

  /** Sends the latest pending ops of a free move or resize (once per animation frame). */
  const flush = (): void => {
    frame.current = null;
    const current = gesture.current;
    if (current?.kind !== 'freeMove' && current?.kind !== 'resize') return;
    const ops = current.pending;
    current.pending = null;
    if (ops !== null && ops.length > 0) editor.getState().dispatch(ops);
  };

  const schedule = (): void => {
    if (frame.current !== null) return;
    frame.current =
      typeof window.requestAnimationFrame === 'function'
        ? { api: 'animationFrame', id: window.requestAnimationFrame(flush) }
        : { api: 'timeout', id: window.setTimeout(flush, 16) };
  };

  const stopFrame = (): void => {
    if (frame.current === null) return;
    cancelFrame(frame.current);
    frame.current = null;
  };

  // Unmounted mid-gesture (the runtime failed, the root went away, 다시 시도):
  // no pointerup will come, so drop the pending flush and roll back the drag's
  // transaction, or undo, redo and autosave stay blocked by it.
  useEffect(() => {
    const scheduled = frame;
    const inProgress = gesture;
    return () => {
      if (scheduled.current !== null) cancelFrame(scheduled.current);
      scheduled.current = null;
      const current = inProgress.current;
      inProgress.current = null;
      if (current === null) return;
      gestureSlot.register(null);
      if (
        (current.kind === 'freeMove' || current.kind === 'resize') &&
        editor.getState().transaction !== null
      ) {
        editor.getState().cancelTransaction();
      }
    };
  }, [editor, gestureSlot]);

  const end = (): void => {
    gesture.current = null;
    gestureSlot.register(null);
    setView(EMPTY_VIEW);
  };

  /** Escape: a transaction is rolled back, a stack move is dropped. */
  const cancel = (): void => {
    const current = gesture.current;
    stopFrame();
    if (
      (current?.kind === 'freeMove' || current?.kind === 'resize') &&
      editor.getState().transaction
    ) {
      editor.getState().cancelTransaction();
    }
    end();
  };

  const startDrag = (
    press: Extract<Gesture, { kind: 'press' }>,
    point: Point,
    event: PointerEvent,
  ): void => {
    const state = editor.getState();
    const { selected: current } = selection.getState();
    // The root does not move: a drag from it draws a marquee, as from empty canvas.
    if (press.hit === null || press.hit === rootId) {
      gesture.current = {
        kind: 'marquee',
        start: press.start,
        container: findDropContainer(state.doc, rootId, rects, press.start, getParent),
        additive: event.shiftKey,
        base: event.shiftKey ? current : [],
      };
      gestureSlot.register(cancel);
      return;
    }
    const hit = press.hit;
    if (!commands.canEdit()) {
      gesture.current = { kind: 'ignored' };
      return;
    }
    const parent = getParent(hit);
    const together = current.includes(hit)
      ? current.filter((id) => getParent(id) === parent)
      : [hit];
    const siblings = state.doc.nodes[parent ?? '']?.children ?? [];
    const ids = editableSelection(state.doc, together, getParent).sort(
      (a, b) => siblings.indexOf(a) - siblings.indexOf(b),
    );
    const startUnion = unionRect(
      ids.map((id) => rects[id]).filter((r): r is Rect => r !== undefined),
    );
    if (parent === undefined || ids.length === 0 || startUnion === null) {
      // A locked node (or nothing drawn): no op at all.
      gesture.current = { kind: 'ignored' };
      return;
    }
    if (!current.includes(hit)) selection.getState().select([hit], 'replace');
    const layout = parentLayoutAt(state.doc.nodes, getParent, hit, state.breakpoint);
    if (layout?.mode === 'free') {
      if (!state.beginTransaction('이동').ok) {
        gesture.current = { kind: 'ignored' };
        return;
      }
      const origin = new Map(
        ids.map((id) => {
          const style = effectiveStyle(state.doc.nodes[id]!, state.breakpoint);
          return [id, { x: style.x ?? 0, y: style.y ?? 0 }] as const;
        }),
      );
      gesture.current = {
        kind: 'freeMove',
        start: press.start,
        ids,
        origin,
        startUnion,
        siblings: siblingRects(state.doc, parent, new Set(ids), rects),
        pending: null,
      };
    } else if (layout?.mode === 'stack' || layout?.mode === 'grid') {
      gesture.current = { kind: 'stackMove', start: press.start, ids, target: null, startUnion };
    } else {
      gesture.current = { kind: 'ignored' };
      return;
    }
    gestureSlot.register(cancel);
    moveDrag(point, event);
  };

  const moveDrag = (point: Point, event: Pick<PointerEvent, 'altKey' | 'shiftKey'>): void => {
    const current = gesture.current;
    if (current === null) return;
    const state = editor.getState();
    const threshold = SNAP_PX / zoom;
    switch (current.kind) {
      case 'marquee': {
        const marquee = rectFromPoints(current.start, point);
        const inside = marqueeSelection(state.doc, current.container, rects, marquee, getParent);
        if (current.additive) selection.getState().select([...current.base, ...inside], 'replace');
        else if (inside.length > 0) selection.getState().select(inside, 'replace');
        else selection.getState().clear();
        setView({ ...EMPTY_VIEW, marquee });
        return;
      }
      case 'freeMove': {
        let dx = point.x - current.start.x;
        let dy = point.y - current.start.y;
        const moved = {
          ...current.startUnion,
          x: current.startUnion.x + dx,
          y: current.startUnion.y + dy,
        };
        let guides: SnapGuide[] = [];
        if (!event.altKey) {
          const snap = computeSnap(moved, current.siblings, threshold);
          dx += snap.dx;
          dy += snap.dy;
          guides = snap.guides;
        }
        current.pending = current.ids.map((id) => {
          const origin = current.origin.get(id)!;
          return styleOpAt(id, state.breakpoint, {
            x: Math.round(origin.x + dx),
            y: Math.round(origin.y + dy),
          });
        });
        schedule();
        setView({
          ...EMPTY_VIEW,
          guides,
          sized: {
            ...current.startUnion,
            x: current.startUnion.x + dx,
            y: current.startUnion.y + dy,
          },
        });
        return;
      }
      case 'stackMove': {
        const found = dropTargetAt(
          state.doc,
          rootId,
          rects,
          point,
          getParent,
          current.ids,
          state.breakpoint,
        );
        current.target = found?.target ?? null;
        setView({
          ...EMPTY_VIEW,
          insertion: found?.line ?? null,
          sized: {
            ...current.startUnion,
            x: current.startUnion.x + point.x - current.start.x,
            y: current.startUnion.y + point.y - current.start.y,
          },
        });
        return;
      }
      case 'resize': {
        const delta = { x: point.x - current.start.x, y: point.y - current.start.y };
        let rect = computeResize(current.startRect, current.handle, delta, {
          keepAspect: event.shiftKey,
          min: 1,
        });
        let guides: SnapGuide[] = [];
        if (current.free && !event.altKey && !event.shiftKey) {
          ({ rect, guides } = snapEdges(rect, current.handle, current.siblings, threshold));
        }
        const patch: Record<string, number> = { width: rect.width, height: rect.height };
        if (current.free && current.handle.includes('w')) {
          patch['x'] = Math.round(current.origin.x + rect.x - current.startRect.x);
        }
        if (current.free && current.handle.includes('n')) {
          patch['y'] = Math.round(current.origin.y + rect.y - current.startRect.y);
        }
        current.pending = [styleOpAt(current.id, state.breakpoint, patch)];
        schedule();
        setView({ ...EMPTY_VIEW, guides, sized: rect });
        return;
      }
      default:
        return;
    }
  };

  const finish = (point: Point): void => {
    const current = gesture.current;
    if (current === null) return;
    const state = editor.getState();
    switch (current.kind) {
      case 'press':
        if (current.hit === null) {
          if (!current.shift) selection.getState().clear();
        } else {
          selection.getState().select([current.hit], current.shift ? 'toggle' : 'replace');
        }
        break;
      case 'freeMove':
      case 'resize':
        stopFrame();
        flush();
        state.commitTransaction();
        break;
      case 'stackMove': {
        const target =
          current.target ??
          dropTargetAt(state.doc, rootId, rects, point, getParent, current.ids, state.breakpoint)
            ?.target;
        if (target === undefined || target === null || !commands.canEdit()) break;
        const ops: Op[] = moveOps(state.doc, current.ids, target.parent, target.index, getParent);
        if (target.x !== undefined && target.y !== undefined) {
          // Into a free container: keep the nodes' layout relative to the first one.
          for (const id of current.ids) {
            const rect = rects[id];
            if (rect === undefined) continue;
            ops.push(
              styleOpAt(id, state.breakpoint, {
                x: Math.round(target.x + rect.x - current.startUnion.x),
                y: Math.round(target.y + rect.y - current.startUnion.y),
              }),
            );
          }
        }
        if (ops.length > 0) state.dispatch(ops);
        break;
      }
      default:
        break;
    }
    end();
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || gesture.current !== null) return;
    // The canvas is not focusable: give focus back to the page so the keymap's
    // selection keys (Delete, arrows) apply.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) active.blur();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const point = toDoc(event.clientX, event.clientY);
    const handle = (event.target as HTMLElement).dataset?.['handle'] as ResizeHandle | undefined;
    const primary = selection.getState().selected.at(-1);
    if (handle !== undefined && primary !== undefined) {
      const state = editor.getState();
      const startRect = rects[primary];
      const parent = getParent(primary);
      if (startRect === undefined || !commands.canEdit() || !state.beginTransaction('크기').ok) {
        gesture.current = { kind: 'ignored' };
        return;
      }
      const free =
        parentLayoutAt(state.doc.nodes, getParent, primary, state.breakpoint)?.mode === 'free';
      const style = effectiveStyle(state.doc.nodes[primary]!, state.breakpoint);
      gesture.current = {
        kind: 'resize',
        start: point,
        id: primary,
        handle,
        startRect,
        origin: { x: style.x ?? 0, y: style.y ?? 0 },
        free,
        siblings:
          free && parent !== undefined
            ? siblingRects(state.doc, parent, new Set([primary]), rects)
            : [],
        pending: null,
      };
      gestureSlot.register(cancel);
      setView({ ...EMPTY_VIEW, sized: startRect });
      return;
    }
    gesture.current = {
      kind: 'press',
      start: point,
      client: { x: event.clientX, y: event.clientY },
      hit: hitAt(point),
      shift: event.shiftKey,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const point = toDoc(event.clientX, event.clientY);
    const current = gesture.current;
    if (current === null) {
      selection.getState().setHovered(hitAt(point));
      return;
    }
    if (current.kind === 'press') {
      const travelled = Math.hypot(
        event.clientX - current.client.x,
        event.clientY - current.client.y,
      );
      if (travelled > DRAG_THRESHOLD) {
        selection.getState().setHovered(null);
        startDrag(current, point, event);
      }
      return;
    }
    moveDrag(point, event);
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>): void => {
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    finish(toDoc(event.clientX, event.clientY));
  };

  // Palette drops (dnd-kit). The pointer is the press position plus the drag delta.
  const [dropLine, setDropLine] = useState<Segment | null>(null);
  type PaletteDrag = Pick<DragMoveEvent, 'activatorEvent' | 'delta'>;
  /** Where the dragged item is in client px, when it is over the viewport. */
  const pointerInside = (event: PaletteDrag): Point | null => {
    const start = event.activatorEvent as Partial<MouseEvent>;
    if (typeof start.clientX !== 'number' || typeof start.clientY !== 'number') return null;
    const client = { x: start.clientX + event.delta.x, y: start.clientY + event.delta.y };
    const area = viewportRef.current?.getBoundingClientRect();
    const inside =
      area !== undefined &&
      client.x >= area.left &&
      client.x <= area.right &&
      client.y >= area.top &&
      client.y <= area.bottom;
    return inside ? client : null;
  };
  const droppedInside = (event: PaletteDrag): boolean => pointerInside(event) !== null;
  const paletteTarget = (event: PaletteDrag): DropTarget | null => {
    const client = pointerInside(event);
    if (client === null) {
      setDropLine(null);
      return null;
    }
    const latest = editor.getState();
    const found = dropTargetAt(
      latest.doc,
      rootId,
      rects,
      toDoc(client.x, client.y),
      getParent,
      [],
      latest.breakpoint,
    );
    setDropLine(found?.line ?? null);
    return found?.target ?? null;
  };
  useDndMonitor({
    onDragMove(event) {
      if (commands.canEdit()) paletteTarget(event);
    },
    onDragEnd(event) {
      const data = event.active.data.current as PaletteDragData | undefined;
      const target = commands.canEdit() ? paletteTarget(event) : null;
      setDropLine(null);
      if (data === undefined) return;
      if (target === null) {
        // Dropped where nothing can go: say so when the original's root takes nothing.
        if (commands.canEdit() && droppedInside(event)) commands.noteDropRefused();
        return;
      }
      commands.insertFromPalette(data.entryId, target);
    },
    onDragCancel() {
      setDropLine(null);
    },
  });

  const inverse = 1 / zoom;
  const line = (segment: Segment, testId: string, className: string, key?: string | number) => (
    <div
      key={key}
      className={className}
      data-testid={testId}
      style={{
        left: Math.min(segment.x1, segment.x2) - inverse,
        top: Math.min(segment.y1, segment.y2) - inverse,
        width: Math.abs(segment.x2 - segment.x1) + 2 * inverse,
        height: Math.abs(segment.y2 - segment.y1) + 2 * inverse,
      }}
    />
  );

  const primary = selected.length === 1 ? selected[0] : undefined;
  const primaryRect = primary === undefined ? undefined : rects[primary];
  // The one selected node, when it is drawn outside the frame that places it freely.
  const outsideId =
    primary !== undefined && isOutsideFreeParent(doc.nodes, getParent, rects, primary, breakpoint)
      ? primary
      : undefined;
  const showHandles =
    primary !== undefined &&
    primaryRect !== undefined &&
    commands.canEdit() &&
    editableSelection(doc, [primary], getParent).length > 0 &&
    !isEffectivelyLocked(doc.nodes, getParent, primary);
  // Hover is cleared when a drag starts and not set again until it ends.
  const hoverRect = hovered === null ? undefined : rects[hovered];
  const insertion = view.insertion ?? dropLine;

  return (
    <div
      className={styles.overlay}
      data-testid="canvas-overlay"
      style={{ pointerEvents: editingText ? 'none' : 'auto', ['--inv' as string]: inverse }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={cancel}
      onPointerLeave={() => selection.getState().setHovered(null)}
      onDoubleClick={(event) => {
        const hit = hitAt(toDoc(event.clientX, event.clientY));
        // A local instance opens its original; text and pack labels are edited in place.
        if (hit !== null) commands.activate(hit);
      }}
    >
      {hoverRect && (
        <div className={styles.hover} data-testid="canvas-hover" style={box(hoverRect)} />
      )}
      {selected.map((id) => {
        const rect = rects[id];
        return rect === undefined ? null : (
          <div
            key={id}
            className={styles.selection}
            data-testid="canvas-selection"
            data-outside={id === outsideId ? 'true' : undefined}
            style={box(rect)}
          />
        );
      })}
      {showHandles &&
        visibleHandles(primaryRect.width * zoom, primaryRect.height * zoom).map((handle) => {
          const [fx, fy] = HANDLE_POS[handle];
          const size = HANDLE_PX * inverse;
          return (
            <div
              key={handle}
              className={styles.handle}
              data-testid={`resize-handle-${handle}`}
              data-handle={handle}
              style={{
                left: primaryRect.x + primaryRect.width * fx - size / 2,
                top: primaryRect.y + primaryRect.height * fy - size / 2,
                width: size,
                height: size,
                cursor: `${handle}-resize`,
              }}
            />
          );
        })}
      {view.marquee && (
        <div className={styles.marquee} data-testid="canvas-marquee" style={box(view.marquee)} />
      )}
      {insertion && line(insertion, 'canvas-insertion', styles.insertion ?? '')}
      {view.guides.map((guide, index) =>
        line(
          guide.axis === 'x'
            ? { x1: guide.at, y1: guide.from, x2: guide.at, y2: guide.to }
            : { x1: guide.from, y1: guide.at, x2: guide.to, y2: guide.at },
          'canvas-snap-guide',
          styles.guide ?? '',
          index,
        ),
      )}
      {view.sized && (
        <div
          className={styles.sizeLabel}
          data-testid="canvas-size-label"
          style={{
            left: view.sized.x + view.sized.width / 2,
            top: view.sized.y + view.sized.height + 6 * inverse,
            transform: `scale(${inverse}) translateX(-50%)`,
          }}
        >
          {Math.round(view.sized.width)} × {Math.round(view.sized.height)}
        </div>
      )}
    </div>
  );
}

/** Snaps the edges a resize handle moves onto sibling lines. */
function snapEdges(
  rect: Rect,
  handle: ResizeHandle,
  siblings: readonly Rect[],
  threshold: number,
): { rect: Rect; guides: SnapGuide[] } {
  let { x, y, width, height } = rect;
  const guides: SnapGuide[] = [];
  const east = handle.includes('e');
  const west = handle.includes('w');
  if (east || west) {
    const edge = east ? x + width : x;
    const snap = computeSnap({ x: edge, y, width: 0, height }, siblings, threshold);
    if (snap.dx !== 0 || snap.guides.some((g) => g.axis === 'x')) {
      if (east) width = Math.max(1, Math.round(width + snap.dx));
      else {
        const right = x + width;
        width = Math.max(1, Math.round(width - snap.dx));
        x = right - width;
      }
      guides.push(...snap.guides.filter((g) => g.axis === 'x'));
    }
  }
  const north = handle.includes('n');
  const south = handle.includes('s');
  if (north || south) {
    const edge = south ? y + height : y;
    const snap = computeSnap({ x, y: edge, width, height: 0 }, siblings, threshold);
    if (snap.dy !== 0 || snap.guides.some((g) => g.axis === 'y')) {
      if (south) height = Math.max(1, Math.round(height + snap.dy));
      else {
        const bottom = y + height;
        height = Math.max(1, Math.round(height - snap.dy));
        y = bottom - height;
      }
      guides.push(...snap.guides.filter((g) => g.axis === 'y'));
    }
  }
  return { rect: { x, y, width, height }, guides };
}
