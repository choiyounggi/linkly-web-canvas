import type { Rect } from '@linkly/canvas-runtime/protocol';
import type { CanvasDocument } from '@linkly/ir';
import { useDraggable } from '@dnd-kit/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PaletteDragData } from '../palette/Palette';
import { selectionStore } from '../selection/selectionStore';
import { CanvasArea } from '../shell/CanvasArea';
import { EditingAllowedContext } from '../shell/editingAllowed';
import { createEditorStore, EditorStoreProvider, type Surface } from '../store';
import { frame, smallDocument, text } from '../store/testDocument';
import {
  createCanvasCommands,
  createGestureSlot,
  ROOT_NOT_CONTAINER_MESSAGE,
} from './canvasCommands';
import { CanvasDndProvider } from './CanvasDndProvider';
import { dropTargetAt } from './CanvasOverlay';
import { createCanvasStore } from './canvasStore';
import { componentDocument, nestedDocument } from './componentTestDocument';
import { createSurfaceSessionStore } from './surfaceSession';
import type { CanvasController } from './useCanvasController';
import { createViewStore } from './viewStore';

const r = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });

/**
 * root (0,0 1440×600, column stack)
 *   s (0,0 400×96, column stack): t1 (0,0 400×30) t2 (0,30) t3 (0,60)
 *   f (0,100 400×300, free): p (10,110 100×50, x 10 y 10), q (300,300 50×50, x 300 y 200)
 *   lk (0,420 400×50, locked)
 */
function document_(): CanvasDocument {
  const doc = smallDocument();
  doc.nodes = {
    root: frame('root', { children: ['s', 'f', 'lk'] }),
    s: frame('s', { children: ['t1', 't2', 't3'] }),
    t1: text('t1', 'one'),
    t2: text('t2', 'two'),
    t3: text('t3', 'three'),
    f: frame('f', { layout: { mode: 'free' }, children: ['p', 'q'] }),
    p: frame('p', { style: { x: 10, y: 10 } }),
    q: frame('q', { style: { x: 300, y: 200 } }),
    lk: frame('lk', { meta: { locked: true } }),
  };
  return doc;
}

const RECTS: Record<string, Rect> = {
  root: r(0, 0, 1440, 600),
  s: r(0, 0, 400, 96),
  t1: r(0, 0, 400, 30),
  t2: r(0, 30, 400, 30),
  t3: r(0, 60, 400, 30),
  f: r(0, 100, 400, 300),
  p: r(10, 110, 100, 50),
  q: r(300, 300, 50, 50),
  lk: r(0, 420, 400, 50),
};

/** Stands in for a palette item: a dnd-kit draggable carrying PaletteDragData. */
function PaletteItemDouble() {
  const data: PaletteDragData = { entryId: 'frame', name: 'Frame' };
  const { attributes, listeners, setNodeRef } = useDraggable({ id: 'palette:frame', data });
  return (
    <button
      type="button"
      ref={setNodeRef}
      data-testid="drag-source"
      {...attributes}
      {...listeners}
    />
  );
}

function setup({
  allowed = true,
  doc = document_(),
  surface = { kind: 'page' } as Surface,
  rects = RECTS,
} = {}) {
  const store = createEditorStore({ doc });
  expect(store.getState().setSurface(surface)).toBe(true);
  const canvas = createCanvasStore();
  const view = createViewStore();
  const session = createSurfaceSessionStore();
  // The keymap's commands, shared with the overlay as EditorShell does.
  const gesture = createGestureSlot();
  const bridge: CanvasController['bridge'] = { current: null };
  const commands = createCanvasCommands({
    editor: store,
    selection: selectionStore,
    canvas,
    view,
    gesture,
    getBridge: () => bridge.current,
    isEditingAllowed: () => allowed,
    session,
  });
  const controller: CanvasController = { commands, gesture, bridge, setEditingAllowed() {} };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EditorStoreProvider store={store}>
      <EditingAllowedContext value={allowed}>
        <CanvasDndProvider>{children}</CanvasDndProvider>
      </EditingAllowedContext>
    </EditorStoreProvider>
  );
  render(
    <>
      <CanvasArea
        breakpoint="desktop"
        canvasStore={canvas}
        viewStore={view}
        controller={controller}
      />
      <PaletteItemDouble />
    </>,
    { wrapper },
  );
  // The bridge resets the canvas store when it starts: the runtime "answers" after that.
  act(() => canvas.setState({ status: 'ready', rects, palette: [] }));
  const overlay = screen.getByTestId('canvas-overlay');
  const dispatch = vi.spyOn(store.getState(), 'dispatch');
  return { store, canvas, view, overlay, dispatch, commands, gesture, session };
}

const at = (x: number, y: number, extra: Record<string, unknown> = {}) => ({
  clientX: x,
  clientY: y,
  button: 0,
  pointerId: 1,
  ...extra,
});

function drag(target: Element, from: [number, number], to: [number, number], extra = {}) {
  fireEvent.pointerDown(target, at(...from, extra));
  fireEvent.pointerMove(target, at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, extra));
  fireEvent.pointerMove(target, at(...to, extra));
  fireEvent.pointerUp(target, at(...to, extra));
}

const click = (target: Element, x: number, y: number, extra = {}) => {
  fireEvent.pointerDown(target, at(x, y, extra));
  fireEvent.pointerUp(target, at(x, y, extra));
};

/** Holds animation frames until `run()`, so a drag's flush happens only when a test says. */
function holdFrames() {
  const pending = new Map<number, FrameRequestCallback>();
  let next = 0;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    pending.set(++next, callback);
    return next;
  });
  const cancelled = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    pending.delete(id);
  });
  const run = () => {
    const callbacks = [...pending.values()];
    pending.clear();
    act(() => callbacks.forEach((callback) => callback(0)));
  };
  return { run, cancelled, pending };
}

afterEach(() => {
  vi.restoreAllMocks();
  act(() => {
    selectionStore.getState().clear();
    selectionStore.getState().setHovered(null);
  });
});

describe('canvas overlay selection', () => {
  it('selects on click, toggles with Shift and clears on empty canvas', () => {
    const { overlay } = setup();
    click(overlay, 50, 40);
    expect(selectionStore.getState().selected).toEqual(['t2']);
    click(overlay, 50, 130, { shiftKey: true });
    expect(selectionStore.getState().selected).toEqual(['t2', 'p']);
    click(overlay, 50, 40, { shiftKey: true });
    expect(selectionStore.getState().selected).toEqual(['p']);
    expect(screen.getAllByTestId('canvas-selection')).toHaveLength(1);
    click(overlay, 1000, 500);
    expect(selectionStore.getState().selected).toEqual([]);
  });

  it('draws a hover outline from the pointer and from the store, and 8 handles for one selection', () => {
    const { overlay } = setup();
    fireEvent.pointerMove(overlay, at(50, 70));
    expect(selectionStore.getState().hovered).toBe('t3');
    expect(screen.getByTestId('canvas-hover').style.top).toBe('60px');
    act(() => selectionStore.getState().setHovered('q'));
    expect(screen.getByTestId('canvas-hover').style.left).toBe('300px');

    click(overlay, 50, 130);
    for (const handle of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) {
      expect(screen.getByTestId(`resize-handle-${handle}`).style.width).toBe('8px');
    }
  });

  it('shows no handles for a locked node or several nodes, and selects with a marquee', () => {
    const { overlay } = setup();
    act(() => selectionStore.getState().select(['lk']));
    expect(screen.queryByTestId('resize-handle-se')).toBeNull();
    act(() => selectionStore.getState().select(['t1', 't2']));
    expect(screen.queryByTestId('resize-handle-se')).toBeNull();

    // From empty root space up over s and f; lk is locked and not touched anyway.
    drag(overlay, [600, 590], [200, 50]);
    expect(selectionStore.getState().selected).toEqual(['s', 'f']);
    expect(screen.queryByTestId('canvas-marquee')).toBeNull();
  });
});

describe('canvas overlay drags', () => {
  it('moves a node in a free parent as one undo step, with snapping', () => {
    const { store, overlay } = setup();
    // p's left edge 10+23 → 33; no sibling line near. Its bottom 160+5=165… q top 300: far.
    drag(overlay, [50, 130], [73, 135]);
    expect(store.getState().doc.nodes['p']?.style).toMatchObject({ x: 33, y: 15 });
    expect(store.getState().undoStack).toHaveLength(1);

    // jsdom rects stay put: p's right edge would land at 110+187 = 297, 3px from q's
    // left edge (300), so it snaps 3px further than the pointer went.
    drag(overlay, [50, 130], [237, 130]);
    expect(store.getState().doc.nodes['p']?.style.x).toBe(33 + 187 + 3);
  });

  it('turns snapping off while Alt is held, and a cancelled drag leaves the document as it was', () => {
    const { store, overlay } = setup();
    drag(overlay, [50, 130], [237, 130], { altKey: true });
    expect(store.getState().doc.nodes['p']?.style.x).toBe(197);

    const before = store.getState().doc;
    fireEvent.pointerDown(overlay, at(50, 130));
    fireEvent.pointerMove(overlay, at(90, 140));
    expect(screen.getByTestId('canvas-size-label').textContent).toBe('100 × 50');
    fireEvent.pointerCancel(overlay, at(90, 140));
    expect(store.getState().transaction).toBeNull();
    expect(store.getState().doc.nodes['p']).toBe(before.nodes['p']);
    expect(store.getState().undoStack).toHaveLength(1);
    expect(screen.queryByTestId('canvas-size-label')).toBeNull();
  });

  it('reorders in a stack with one move op, the index counted after the move', () => {
    const { store, overlay } = setup();
    drag(overlay, [50, 10], [50, 70]);
    expect(store.getState().doc.nodes['s']?.children).toEqual(['t2', 't1', 't3']);
    expect(store.getState().undoStack.at(-1)?.ops).toEqual([
      { t: 'move', id: 't1', parent: 's', index: 1 },
    ]);
  });

  it('makes no op when dragging a locked node or dropping a container into itself', () => {
    const { overlay, dispatch } = setup();
    // lk is locked and its parent is the page root: the press finds nothing to move.
    act(() => selectionStore.getState().select(['lk']));
    drag(overlay, [50, 440], [50, 20]);
    expect(dispatch).not.toHaveBeenCalled();

    // s is pressed on its own bottom strip and dragged within itself.
    act(() => selectionStore.getState().select(['s']));
    fireEvent.pointerDown(overlay, at(390, 93));
    fireEvent.pointerMove(overlay, at(350, 94));
    expect(screen.queryByTestId('canvas-insertion')).toBeNull();
    fireEvent.pointerUp(overlay, at(350, 94));
    expect(dispatch).not.toHaveBeenCalled();
    expect(selectionStore.getState().selected).toEqual(['s']);
  });

  it('resizes from the se handle to whole px as one undo step', () => {
    const { store, overlay } = setup();
    act(() => selectionStore.getState().select(['p']));
    const handle = screen.getByTestId('resize-handle-se');
    fireEvent.pointerDown(handle, at(110, 160));
    fireEvent.pointerMove(overlay, at(130, 142));
    expect(screen.getByTestId('canvas-size-label').textContent).toBe('120 × 32');
    fireEvent.pointerUp(overlay, at(130, 142));
    expect(store.getState().doc.nodes['p']?.style).toMatchObject({ width: 120, height: 32, x: 10 });
    expect(store.getState().undoStack).toHaveLength(1);
  });

  it('makes no op from any drag while editing is not allowed', () => {
    const { overlay, dispatch } = setup({ allowed: false });
    drag(overlay, [50, 130], [90, 160]);
    drag(overlay, [50, 10], [50, 70]);
    expect(dispatch).not.toHaveBeenCalled();
    expect(screen.queryByTestId('resize-handle-se')).toBeNull();
  });
});

describe('canvas overlay while a drag holds a transaction', () => {
  it('rolls the drag back and cancels its frame when the overlay goes away mid-drag', () => {
    const frames = holdFrames();
    const { store, canvas, overlay, dispatch, gesture } = setup();
    drag(overlay, [50, 130], [73, 135]);
    frames.run();
    const afterFirst = store.getState().doc;
    expect(afterFirst.nodes['p']?.style).toMatchObject({ x: 33, y: 15 });

    fireEvent.pointerDown(overlay, at(50, 130));
    fireEvent.pointerMove(overlay, at(90, 140));
    frames.run();
    fireEvent.pointerMove(overlay, at(120, 150));
    expect(store.getState().transaction).not.toBeNull();
    expect(frames.pending.size).toBe(1);
    const calls = dispatch.mock.calls.length;
    frames.cancelled.mockClear();

    // The runtime navigated away: the overlay unmounts with no pointerup.
    act(() => canvas.setState({ status: 'failed', failure: 'navigated' }));
    expect(screen.queryByTestId('canvas-overlay')).toBeNull();
    expect(store.getState().transaction).toBeNull();
    expect(frames.cancelled).toHaveBeenCalledTimes(1);
    expect(frames.pending.size).toBe(0);
    expect(store.getState().doc.nodes['p']).toEqual(afterFirst.nodes['p']);
    expect(gesture.cancel()).toBe(false);
    frames.run();
    expect(dispatch.mock.calls.length).toBe(calls);

    expect(store.getState().undo().ok).toBe(true);
    expect(store.getState().doc.nodes['p']?.style).toMatchObject({ x: 10, y: 10 });
  });

  it('leaves a transaction it did not open alone when it goes away with no drag', () => {
    const { store, canvas } = setup();
    expect(store.getState().beginTransaction('elsewhere').ok).toBe(true);
    act(() => canvas.setState({ status: 'failed', failure: 'navigated' }));
    expect(screen.queryByTestId('canvas-overlay')).toBeNull();
    expect(store.getState().transaction?.label).toBe('elsewhere');
  });

  it('makes no op from Delete, ⌘D, arrows, Enter or a palette insert during a free move', () => {
    const frames = holdFrames();
    const { store, overlay, dispatch, commands } = setup();
    const before = store.getState().doc;
    fireEvent.pointerDown(overlay, at(50, 130));
    fireEvent.pointerMove(overlay, at(73, 135));
    expect(store.getState().transaction).not.toBeNull();
    expect(selectionStore.getState().selected).toEqual(['p']);

    commands.deleteSelection();
    commands.duplicate();
    commands.nudge('ArrowRight', true);
    expect(commands.startTextEdit('t1')).toBe(false);
    expect(commands.insertFromPalette('frame')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();

    // The drag's own flush still goes through.
    frames.run();
    expect(dispatch).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(overlay, at(73, 135));
    expect(store.getState().transaction).toBeNull();
    expect(store.getState().doc.nodes['p']?.style).toMatchObject({ x: 33, y: 15 });
    expect(store.getState().undoStack).toHaveLength(1);

    store.getState().undo();
    expect(store.getState().doc.nodes).toEqual(before.nodes);
  });
});

describe('canvas overlay at 50% zoom', () => {
  // jsdom puts the frame at client (0, 0): client px = document px × 0.5.
  const half = () => {
    const result = setup();
    act(() => result.view.setState({ zoom: 0.5 }));
    return result;
  };

  it('turns client px into document px for clicks, and keeps handles 8 screen px', () => {
    const { overlay } = half();
    // Client (25, 20) is document (50, 40): t2. At zoom 1 it would be t1.
    click(overlay, 25, 20);
    expect(selectionStore.getState().selected).toEqual(['t2']);
    click(overlay, 25, 65);
    expect(selectionStore.getState().selected).toEqual(['p']);
    // 16 document px × 0.5 = 8 screen px.
    expect(screen.getByTestId('resize-handle-se').style.width).toBe('16px');
  });

  it('hides the middle handles on an axis under 24 screen px, never the corners', () => {
    const { canvas } = half();
    const shown = () =>
      screen
        .getAllByTestId(/^resize-handle-/)
        .map((handle) => handle.dataset['handle'])
        .sort();
    // q: 23.5 × 24 screen px, too narrow for n and s, just tall enough for e and w.
    act(() => canvas.setState({ rects: { ...RECTS, q: r(300, 300, 47, 48) } }));
    act(() => selectionStore.getState().select(['q']));
    expect(shown()).toEqual(['e', 'ne', 'nw', 'se', 'sw', 'w']);
    // t1: 200 × 15 screen px.
    act(() => selectionStore.getState().select(['t1']));
    expect(shown()).toEqual(['n', 'ne', 'nw', 's', 'se', 'sw']);
    // p: 50 × 25 screen px, all eight.
    act(() => selectionStore.getState().select(['p']));
    expect(shown()).toHaveLength(8);
  });

  it('snaps within 4 screen px, which is 8 document px', () => {
    const { store, overlay } = half();
    // p's right edge 110 + 184 = 294 lands 6 document px (3 screen px) from q's left edge 300.
    fireEvent.pointerDown(overlay, at(25, 65));
    fireEvent.pointerMove(overlay, at(70, 65));
    fireEvent.pointerMove(overlay, at(117, 65));
    expect(screen.getAllByTestId('canvas-snap-guide')).toHaveLength(1);
    fireEvent.pointerUp(overlay, at(117, 65));
    expect(store.getState().doc.nodes['p']?.style.x).toBe(10 + 184 + 6);
  });
});

describe('canvas overlay on a component original', () => {
  const ROW: Surface = { kind: 'component', id: 'cmp_row' };
  const LEAF: Surface = { kind: 'component', id: 'cmp_leaf' };

  it('draws a marquee from a drag on the root and leaves the root where it was', () => {
    // row (0,0 400×200): name (0,0 400×30), box (0,30 400×60) ── inner (0,30 400×30)
    const { store, overlay, dispatch } = setup({
      doc: componentDocument(),
      surface: ROW,
      rects: {
        row: r(0, 0, 400, 200),
        name: r(0, 0, 400, 30),
        box: r(0, 30, 400, 60),
        inner: r(0, 30, 400, 30),
      },
    });
    const before = store.getState().doc;
    // (200, 150) is on the root below its children: a click there selects it.
    click(overlay, 200, 150);
    expect(selectionStore.getState().selected).toEqual(['row']);

    fireEvent.pointerDown(overlay, at(200, 150));
    // The first move past the threshold starts the drag, the next one draws it.
    fireEvent.pointerMove(overlay, at(230, 160));
    fireEvent.pointerMove(overlay, at(250, 170));
    expect(screen.getByTestId('canvas-marquee')).toBeDefined();
    expect(store.getState().transaction).toBeNull();
    fireEvent.pointerUp(overlay, at(250, 170));
    expect(screen.queryByTestId('canvas-marquee')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.getState().doc).toBe(before);
    expect(store.getState().doc.nodes['row']?.style).toEqual(before.nodes['row']?.style);
  });

  it('says a leaf root takes nothing only for a palette drop on the canvas, not one outside it', () => {
    const { store, session, dispatch } = setup({
      doc: nestedDocument(),
      surface: LEAF,
      rects: { leaf: r(0, 0, 400, 30) },
    });
    const viewport = screen.getByTestId('canvas-viewport');
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      return this === viewport
        ? DOMRect.fromRect({ x: 0, y: 0, width: 1000, height: 800 })
        : DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
    });
    const source = screen.getByTestId('drag-source');
    const paletteDrag = (to: [number, number]) => {
      // The palette sits below the canvas here: the press starts outside it.
      fireEvent.pointerDown(source, at(500, 900, { isPrimary: true }));
      fireEvent.pointerMove(document, at(500, 880, { isPrimary: true }));
      fireEvent.pointerMove(document, at(...to, { isPrimary: true }));
      fireEvent.pointerUp(document, at(...to, { isPrimary: true }));
    };
    const before = store.getState().doc;

    paletteDrag([500, 950]);
    expect(session.getState().message).toBeNull();
    expect(store.getState().doc).toBe(before);

    paletteDrag([100, 10]);
    expect(session.getState().message).toBe(ROOT_NOT_CONTAINER_MESSAGE);
    expect(store.getState().doc).toBe(before);
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('canvas overlay outside-parent mark', () => {
  const outsideRects = { ...RECTS, q: r(380, 300, 50, 50) };
  const box = () => screen.getByTestId('canvas-selection');

  it('marks the one selected node drawn outside its free parent', () => {
    setup({ rects: outsideRects });
    act(() => selectionStore.getState().select(['q']));
    expect(box().dataset['outside']).toBe('true');
  });

  it('does not mark a node inside, several selected nodes, or a stack parent', () => {
    const { store, canvas } = setup();
    act(() => selectionStore.getState().select(['q']));
    expect(box().dataset['outside']).toBeUndefined();
    act(() => {
      canvas.setState({ rects: outsideRects });
      selectionStore.getState().select(['q', 'p']);
    });
    expect(screen.getAllByTestId('canvas-selection').every((el) => !el.dataset['outside'])).toBe(
      true,
    );
    // f is free on desktop only: on mobile it is a stack, so q is not "outside" there.
    act(() => {
      store.getState().dispatch({
        t: 'setLayout',
        id: 'f',
        bp: 'mobile',
        layout: {
          mode: 'stack',
          direction: 'column',
          gap: 0,
          align: 'start',
          justify: 'start',
          wrap: false,
        },
      });
      store.setState({ breakpoint: 'mobile' });
      selectionStore.getState().select(['q']);
    });
    expect(box().dataset['outside']).toBeUndefined();
  });

  it('marks it on mobile where the parent is free only there', () => {
    const doc = document_();
    doc.nodes['s'] = { ...doc.nodes['s']!, responsiveLayout: { mobile: { mode: 'free' } } };
    const { store } = setup({ doc, rects: { ...RECTS, t3: r(0, 60, 500, 30) } });
    act(() => selectionStore.getState().select(['t3']));
    expect(box().dataset['outside']).toBeUndefined();
    act(() => store.setState({ breakpoint: 'mobile' }));
    expect(box().dataset['outside']).toBe('true');
  });
});

describe('dropTargetAt', () => {
  it('drops into the container under the point, with its insertion line', () => {
    const doc = document_();
    const { getParent } = createEditorStore({ doc }).getState();
    const found = dropTargetAt(doc, 'root', RECTS, { x: 10, y: 40 }, getParent);
    expect(found?.target).toEqual({ parent: 's', index: 1 });
    expect(found?.line).not.toBeNull();
  });

  it('uses the container layout of the breakpoint: free on mobile gives x / y and no line', () => {
    const doc = document_();
    doc.nodes['s'] = { ...doc.nodes['s']!, responsiveLayout: { mobile: { mode: 'free' } } };
    const { getParent } = createEditorStore({ doc }).getState();
    const mobile = dropTargetAt(doc, 'root', RECTS, { x: 10, y: 40 }, getParent, [], 'mobile');
    expect(mobile).toEqual({ target: { parent: 's', index: 3, x: 10, y: 40 }, line: null });
    const desktop = dropTargetAt(doc, 'root', RECTS, { x: 10, y: 40 }, getParent, [], 'desktop');
    expect(desktop?.target).toEqual({ parent: 's', index: 1 });
  });

  it('finds no place in a leaf root (a component made from one Text), so no line either', () => {
    const doc = smallDocument();
    doc.nodes = { leaf: text('leaf', 'Leaf') };
    const { getParent } = createEditorStore({ doc }).getState();
    expect(
      dropTargetAt(doc, 'leaf', { leaf: r(0, 0, 400, 30) }, { x: 5, y: 5 }, getParent),
    ).toBeNull();
    expect(dropTargetAt(doc, 'leaf', {}, { x: 5, y: 5 }, getParent)).toBeNull();
  });
});
