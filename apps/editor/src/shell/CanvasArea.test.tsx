import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasDndProvider } from '../canvas/CanvasDndProvider';
import { createCanvasStore } from '../canvas/canvasStore';
import { createViewStore } from '../canvas/viewStore';
import { selectionStore } from '../selection/selectionStore';
import { createEditorStore, EditorStoreProvider } from '../store';
import { smallDocument } from '../store/testDocument';
import { CanvasArea, visibleFrameArea } from './CanvasArea';
import type { BreakpointId } from './breakpoints';

function setup(breakpoint: BreakpointId = 'desktop', doc = smallDocument()) {
  const store = createEditorStore({ doc });
  const canvas = createCanvasStore();
  const viewStore = createViewStore();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EditorStoreProvider store={store}>
      <CanvasDndProvider>{children}</CanvasDndProvider>
    </EditorStoreProvider>
  );
  const view = render(
    <CanvasArea breakpoint={breakpoint} canvasStore={canvas} viewStore={viewStore} />,
    { wrapper },
  );
  const frame = () => screen.getByTestId('canvas-frame') as HTMLIFrameElement;
  return { store, canvas, view, frame, viewStore };
}

const emptyDocument = () => {
  const doc = smallDocument();
  return { ...doc, nodes: { ...doc.nodes, root: { ...doc.nodes['root']!, children: [] } } };
};

describe('CanvasArea', () => {
  it('embeds the runtime in a sandbox iframe (scripts only) with the editor origin', () => {
    const { frame } = setup();
    expect(frame().getAttribute('sandbox')).toBe('allow-scripts');
    const src = new URL(frame().src);
    expect(src.origin).toBe('http://localhost:5174');
    expect(src.searchParams.get('editorOrigin')).toBe(window.location.origin);
    expect(src.searchParams.get('nonce')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it.each([
    ['desktop', 1440],
    ['tablet', 768],
    ['mobile', 375],
  ] as const)('sizes the frame %s to %ipx and keeps the label', (breakpoint, width) => {
    const { frame } = setup(breakpoint);
    expect(frame().parentElement?.style.width).toBe(`${width}px`);
    expect(screen.getByTestId('canvas-label').textContent).toContain(`${width}px`);
  });

  it('marks the frame focused when Tab moves focus into it, not for a text edit, and clears it on return', () => {
    const { frame } = setup();
    expect(frame().hasAttribute('data-focused')).toBe(false);
    // Another window or app taking focus is not the frame.
    fireEvent.blur(window);
    expect(frame().hasAttribute('data-focused')).toBe(false);
    // Focus going into the runtime's document: this window blurs with the iframe active.
    act(() => frame().focus());
    expect(document.activeElement).toBe(frame());
    fireEvent.blur(window);
    expect(frame().hasAttribute('data-focused')).toBe(true);
    fireEvent.focus(window);
    expect(frame().hasAttribute('data-focused')).toBe(false);

    // A double-click edit: its focus moving in draws no ring, and none is left when it ends.
    fireEvent.blur(window);
    expect(frame().hasAttribute('data-focused')).toBe(true);
    act(() => selectionStore.getState().setEditingText('n1'));
    expect(frame().hasAttribute('data-focused')).toBe(false);
    fireEvent.blur(window);
    expect(frame().hasAttribute('data-focused')).toBe(false);
    act(() => selectionStore.getState().setEditingText(null));
    expect(frame().hasAttribute('data-focused')).toBe(false);
    // Tab back into the frame later: the ring again.
    fireEvent.blur(window);
    expect(frame().hasAttribute('data-focused')).toBe(true);
  });

  it('is at least 600px tall and grows with the content height', () => {
    const { frame, canvas } = setup();
    expect(frame().parentElement?.style.height).toBe('600px');
    act(() => canvas.setState({ contentHeight: 1200 }));
    expect(frame().parentElement?.style.height).toBe('1200px');
    act(() => canvas.setState({ contentHeight: 0 }));
    expect(frame().parentElement?.style.height).toBe('600px');
  });

  it('shows loading until the runtime is ready', () => {
    const { canvas } = setup();
    expect(screen.getByTestId('canvas-runtime-loading').textContent).toBe('캔버스를 준비하는 중…');
    act(() => canvas.setState({ status: 'ready' }));
    expect(screen.queryByTestId('canvas-runtime-loading')).toBeNull();
  });

  it('shows the failure with 다시 시도, which loads a new iframe', async () => {
    const user = userEvent.setup();
    const { canvas, frame } = setup();
    const first = frame();
    act(() => canvas.setState({ status: 'failed', failure: 'timeout' }));
    expect(screen.getByRole('alert').textContent).toContain('캔버스를 불러오지 못했습니다');
    expect(first.hidden).toBe(true);
    expect(screen.queryByTestId('canvas-runtime-loading')).toBeNull();

    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(frame()).not.toBe(first);
    expect(new URL(frame().src).searchParams.get('nonce')).not.toBe(
      new URL(first.src).searchParams.get('nonce'),
    );
    expect(canvas.getState()).toMatchObject({ status: 'connecting', failure: null });
    expect(screen.queryByTestId('canvas-runtime-failed')).toBeNull();
  });

  it('says the canvas reopened when the frame loads a second page', () => {
    const { canvas, frame } = setup();
    act(() => {
      frame().dispatchEvent(new Event('load'));
      frame().dispatchEvent(new Event('load'));
    });
    expect(canvas.getState()).toMatchObject({ status: 'failed', failure: 'navigated' });
    expect(screen.getByRole('alert').textContent).toContain('캔버스가 예기치 않게 다시 열렸습니다');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy();
  });

  it('shows the empty state over the frame only while the page root has no children', () => {
    setup('desktop', emptyDocument());
    expect(screen.getByTestId('canvas-empty').textContent).toBe(
      '왼쪽 도구 모음에서 컴포넌트를 끌어다 놓으세요',
    );
  });

  it('hides the empty state once the root has a child, and shows it for a page-less document', () => {
    const { store } = setup('desktop', emptyDocument());
    act(() => {
      store.getState().dispatch({
        t: 'insert',
        parent: 'root',
        index: 0,
        nodes: [
          { id: 'n1', kind: 'frame', props: {}, layout: { mode: 'none' }, style: {}, children: [] },
        ],
      });
    });
    expect(screen.queryByTestId('canvas-empty')).toBeNull();
    act(() => store.getState().loadDocument({ ...smallDocument(), pages: {} }));
    expect(screen.getByTestId('canvas-empty')).toBeTruthy();
  });
});

const box = (left: number, top: number, right: number, bottom: number) => ({
  left,
  top,
  right,
  bottom,
});

describe('visibleFrameArea', () => {
  const canvas = box(260, 48, 1000, 800);
  const viewport = box(260, 90, 1000, 800);

  it('is the frame itself when it is smaller than the viewport, relative to the canvas', () => {
    expect(visibleFrameArea(canvas, viewport, box(290, 108, 970, 390))).toEqual({
      left: 30,
      top: 60,
      width: 680,
      height: 282,
    });
  });

  it('is the visible part of the viewport when the frame is larger or scrolled', () => {
    expect(visibleFrameArea(canvas, viewport, box(-200, -300, 1240, 1500))).toEqual({
      left: 0,
      top: 42,
      width: 740,
      height: 710,
    });
    expect(visibleFrameArea(canvas, viewport, box(290, 500, 970, 2000))?.top).toBe(452);
  });

  it('is null when nothing of the frame shows or nothing is laid out', () => {
    expect(visibleFrameArea(canvas, viewport, box(290, 900, 970, 1200))).toBeNull();
    expect(visibleFrameArea(canvas, viewport, box(290, 800, 970, 1200))).toBeNull();
    const none = box(0, 0, 0, 0);
    expect(visibleFrameArea(none, none, none)).toBeNull();
  });
});

describe('CanvasArea hints placement', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('puts the hints over the visible frame, follows scrolling, and falls back without layout', () => {
    const { frame } = setup('desktop', emptyDocument());
    const frameBox = frame().parentElement!.parentElement!;
    const viewport = frameBox.parentElement!.parentElement!;
    const main = screen.getByRole('main');
    let frameTop = 108;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const [l, t, r, b] =
        this === main
          ? [260, 48, 1000, 800]
          : this === viewport
            ? [260, 90, 1000, 800]
            : this === frameBox
              ? [290, frameTop, 970, frameTop + 282]
              : [0, 0, 0, 0];
      return DOMRect.fromRect({ x: l, y: t, width: r - l, height: b - t });
    });
    const hints = screen.getByTestId('canvas-hints');
    expect(hints.contains(screen.getByTestId('canvas-empty'))).toBe(true);

    fireEvent.scroll(viewport);
    expect(hints.style).toMatchObject({
      left: '30px',
      top: '60px',
      width: '680px',
      height: '282px',
    });
    expect(hints.style.bottom).toBe('auto');

    frameTop = 700; // scrolled: only 100px of the frame shows
    fireEvent.scroll(viewport);
    expect(hints.style).toMatchObject({ top: '652px', height: '100px' });

    frameTop = 900; // scrolled out: back to the whole canvas
    fireEvent.scroll(viewport);
    expect(hints.style).toMatchObject({ left: '', top: '', bottom: '', height: '' });
  });
});
