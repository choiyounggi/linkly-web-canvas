import type { Rect } from '@linkly/canvas-runtime/protocol';
import type { CanvasDocument } from '@linkly/ir';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCanvasCommands, createGestureSlot } from '../canvas/canvasCommands';
import { CanvasDndProvider } from '../canvas/CanvasDndProvider';
import { createCanvasStore } from '../canvas/canvasStore';
import { componentDocument, localInstance } from '../canvas/componentTestDocument';
import { bindSurfaceSession, surfaceSessionStore } from '../canvas/surfaceSession';
import type { CanvasController } from '../canvas/useCanvasController';
import { createViewStore } from '../canvas/viewStore';
import { bindSelectionToDocument, selectionStore } from '../selection/selectionStore';
import { createEditorStore, EditorStoreProvider } from '../store';
import { CanvasArea } from './CanvasArea';
import { EditingAllowedContext } from './editingAllowed';
import { instanceCountText } from './SurfaceBanner';

const r = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });

/** Page: inst1 (0,0), inst2 (0,40), btn (0,80). Original: name (0,0), box (0,30). */
const RECTS: Record<string, Rect> = {
  root: r(0, 0, 1440, 600),
  inst1: r(0, 0, 400, 30),
  inst2: r(0, 40, 400, 30),
  btn: r(0, 80, 100, 30),
  label: r(0, 120, 400, 30),
};

function setup(doc: CanvasDocument = componentDocument()) {
  const store = createEditorStore({ doc });
  const canvas = createCanvasStore();
  const gesture = createGestureSlot();
  const bridge: CanvasController['bridge'] = { current: null };
  const commands = createCanvasCommands({
    editor: store,
    selection: selectionStore,
    canvas,
    view: createViewStore(),
    gesture,
    getBridge: () => bridge.current,
    isEditingAllowed: () => true,
  });
  const controller: CanvasController = { commands, gesture, bridge, setEditingAllowed() {} };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EditorStoreProvider store={store}>
      <EditingAllowedContext value={true}>
        <CanvasDndProvider>{children}</CanvasDndProvider>
      </EditingAllowedContext>
    </EditorStoreProvider>
  );
  render(<CanvasArea breakpoint="desktop" canvasStore={canvas} controller={controller} />, {
    wrapper,
  });
  act(() => canvas.setState({ status: 'ready', rects: RECTS, palette: [] }));
  // EditorShell's bindings.
  unbind.push(bindSurfaceSession(surfaceSessionStore, store));
  unbind.push(bindSelectionToDocument(selectionStore, store));
  const startTextEdit = vi.spyOn(commands, 'startTextEdit');
  return { store, canvas, commands, startTextEdit };
}

const bannerText = () => screen.getByTestId('surface-banner-text').textContent;

const unbind: (() => void)[] = [];

afterEach(() => {
  for (const stop of unbind.splice(0)) stop();
  vi.restoreAllMocks();
  act(() => {
    selectionStore.getState().clear();
    surfaceSessionStore.getState().setMessage(null);
    surfaceSessionStore.getState().setEnteredFrom(null);
  });
});

describe('instanceCountText', () => {
  it('says how many instances follow the original, or that none do', () => {
    expect(instanceCountText(0)).toBe('인스턴스 없음');
    expect(instanceCountText(1)).toBe('인스턴스 1곳에 반영');
    expect(instanceCountText(3)).toBe('인스턴스 3곳에 반영');
  });
});

describe('SurfaceBanner over the canvas', () => {
  it('is not there on the page', () => {
    setup();
    expect(screen.queryByTestId('surface-banner')).toBeNull();
  });

  it('opens the original on a double-click on a local instance, with its name and count', () => {
    const { store, startTextEdit } = setup();
    fireEvent.doubleClick(screen.getByTestId('canvas-overlay'), { clientX: 10, clientY: 10 });
    expect(store.getState().surface).toEqual({ kind: 'component', id: 'cmp_row' });
    expect(startTextEdit).not.toHaveBeenCalled();
    expect(screen.getByTestId('surface-banner').getAttribute('role')).toBe('status');
    expect(bannerText()).toBe('컴포넌트 원본 편집 중 · UserRow · 인스턴스 2곳에 반영');
  });

  it('starts a text edit, not the original, on a double-click on a pack instance', () => {
    const { store, startTextEdit } = setup();
    fireEvent.doubleClick(screen.getByTestId('canvas-overlay'), { clientX: 10, clientY: 90 });
    expect(startTextEdit).toHaveBeenCalledWith('btn');
    expect(store.getState().surface).toEqual({ kind: 'page' });
    expect(screen.queryByTestId('surface-banner')).toBeNull();
  });

  it('counts one, three and no instances', () => {
    const doc = componentDocument();
    doc.nodes['root'] = { ...doc.nodes['root']!, children: ['inst1', 'btn', 'label'] };
    delete doc.nodes['inst2'];
    const { store } = setup(doc);
    act(() => void store.getState().setSurface({ kind: 'component', id: 'cmp_row' }));
    expect(bannerText()).toContain('인스턴스 1곳에 반영');
    // An insert takes one subtree: one op per new instance.
    let inserted = false;
    act(() => {
      inserted = store.getState().dispatch([
        { t: 'insert', parent: 'root', index: 0, nodes: [localInstance('i2')] },
        { t: 'insert', parent: 'root', index: 0, nodes: [localInstance('i3')] },
      ]).ok;
    });
    expect(inserted).toBe(true);
    expect(bannerText()).toContain('인스턴스 3곳에 반영');
    act(
      () =>
        void store.getState().dispatch([
          { t: 'remove', id: 'i2' },
          { t: 'remove', id: 'i3' },
          { t: 'remove', id: 'inst1' },
        ]),
    );
    expect(bannerText()).toBe('컴포넌트 원본 편집 중 · UserRow · 인스턴스 없음');
  });

  it('goes back to the page from its keyboard-reachable button, selecting the instance', async () => {
    const user = userEvent.setup();
    const { store } = setup();
    fireEvent.doubleClick(screen.getByTestId('canvas-overlay'), { clientX: 10, clientY: 45 });
    const button = screen.getByRole('button', { name: '페이지로 돌아가기' });
    button.focus();
    expect(document.activeElement).toBe(button);
    await user.keyboard('{Enter}');
    expect(store.getState().surface).toEqual({ kind: 'page' });
    expect(selectionStore.getState().selected).toEqual(['inst2']);
    expect(screen.queryByTestId('surface-banner')).toBeNull();
  });

  it('shows the delete message, and hides it after the next successful edit', () => {
    const { store, commands } = setup();
    act(() => void commands.enterComponent('inst1'));
    act(() => selectionStore.getState().select(['name']));
    // The commands wait for a ready runtime and editing allowed: both hold here.
    act(() => commands.deleteSelection());
    expect(screen.getByTestId('surface-banner-message').textContent).toBe(
      "'title' 값으로 밖에 내보낸 요소라 지울 수 없습니다. 먼저 노출을 해제하세요",
    );
    expect(store.getState().doc.nodes['name']).toBeDefined();
    act(() => void store.getState().dispatch({ t: 'setText', id: 'inner', text: 'x' }));
    expect(screen.queryByTestId('surface-banner-message')).toBeNull();
  });
});
