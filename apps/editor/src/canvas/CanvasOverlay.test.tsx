import type { Rect } from '@linkly/canvas-runtime/protocol';
import type { CanvasDocument } from '@linkly/ir';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { selectionStore } from '../selection/selectionStore';
import { CanvasArea } from '../shell/CanvasArea';
import { EditingAllowedContext } from '../shell/editingAllowed';
import { createEditorStore, EditorStoreProvider } from '../store';
import { frame, smallDocument, text } from '../store/testDocument';
import { CanvasDndProvider } from './CanvasDndProvider';
import { createCanvasStore } from './canvasStore';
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

function setup({ allowed = true } = {}) {
  const store = createEditorStore({ doc: document_() });
  const canvas = createCanvasStore();
  const view = createViewStore();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EditorStoreProvider store={store}>
      <EditingAllowedContext value={allowed}>
        <CanvasDndProvider>{children}</CanvasDndProvider>
      </EditingAllowedContext>
    </EditorStoreProvider>
  );
  render(<CanvasArea breakpoint="desktop" canvasStore={canvas} viewStore={view} />, { wrapper });
  // The bridge resets the canvas store when it starts: the runtime "answers" after that.
  act(() => canvas.setState({ status: 'ready', rects: RECTS, palette: [] }));
  const overlay = screen.getByTestId('canvas-overlay');
  const dispatch = vi.spyOn(store.getState(), 'dispatch');
  return { store, canvas, view, overlay, dispatch };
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

afterEach(() => {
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
