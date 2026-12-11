import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { CanvasOverlay } from '../canvas/CanvasOverlay';
import {
  canvasStore as defaultCanvasStore,
  type CanvasStore,
  type RuntimeFailure,
} from '../canvas/canvasStore';
import { isContainer } from '../canvas/geometry';
import { createRuntimeBridge } from '../canvas/runtimeBridge';
import { canvasRuntimeUrl, newNonce } from '../canvas/runtimeUrl';
import { useCanvasController, type CanvasController } from '../canvas/useCanvasController';
import {
  effectiveZoom,
  fitZoom,
  viewStore as defaultViewStore,
  type ViewStore,
} from '../canvas/viewStore';
import { selectionStore } from '../selection/selectionStore';
import { surfaceRootId, useEditorStore, useEditorStoreApi } from '../store';
import { BREAKPOINTS, type BreakpointId } from './breakpoints';
import { useEditingAllowed } from './editingAllowed';
import { SurfaceBanner } from './SurfaceBanner';
import styles from './CanvasArea.module.css';

/** The iframe is never shorter than this, so an empty page still has room to drop into. */
export const CANVAS_MIN_HEIGHT = 600;

const FAILURE_TEXT: Record<RuntimeFailure, string> = {
  timeout: '캔버스를 불러오지 못했습니다',
  rejectedLoad: '캔버스를 불러오지 못했습니다',
  navigated: '캔버스가 예기치 않게 다시 열렸습니다',
};

type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;

/**
 * Where the frame shows inside the viewport, relative to the canvas element.
 * Null when nothing of it shows or nothing is laid out.
 */
export function visibleFrameArea(
  canvas: Box,
  viewport: Box,
  frame: Box,
): { left: number; top: number; width: number; height: number } | null {
  const left = Math.max(viewport.left, frame.left);
  const right = Math.min(viewport.right, frame.right);
  const top = Math.max(viewport.top, frame.top);
  const bottom = Math.min(viewport.bottom, frame.bottom);
  if (right <= left || bottom <= top) return null;
  return {
    left: left - canvas.left,
    top: top - canvas.top,
    width: right - left,
    height: bottom - top,
  };
}

/** Every iframe gets its own one-time nonce, carried in its URL. */
function newRuntimeFrame(): { nonce: string; src: string } {
  const nonce = newNonce();
  const configured = import.meta.env['VITE_CANVAS_RUNTIME_URL'] as string | undefined;
  return { nonce, src: canvasRuntimeUrl(configured, window.location.origin, nonce) };
}

export function CanvasArea({
  breakpoint,
  canvasStore = defaultCanvasStore,
  viewStore = defaultViewStore,
  controller,
}: {
  breakpoint: BreakpointId;
  canvasStore?: CanvasStore;
  viewStore?: ViewStore;
  /** EditorShell shares its controller with the keymap; standalone, CanvasArea makes one. */
  controller?: CanvasController;
}) {
  const current = BREAKPOINTS.find((item) => item.id === breakpoint) ?? BREAKPOINTS[0];
  const store = useEditorStoreApi();
  const editingAllowed = useEditingAllowed();
  const ownController = useCanvasController({
    editor: store,
    canvas: canvasStore,
    view: viewStore,
    editingAllowed,
  });
  const { commands, gesture, bridge: bridgeRef } = controller ?? ownController;
  const rootId = useEditorStore((state) => surfaceRootId(state.doc, state.surface));
  const isEmpty = useEditorStore((state) => {
    const root = surfaceRootId(state.doc, state.surface);
    const node = root === null ? undefined : state.doc.nodes[root];
    if (node === undefined) return true;
    // A component whose root is a leaf (one Text made into a component) is not empty.
    if (state.surface.kind === 'component' && !isContainer(node)) return false;
    return node.children.length === 0;
  });
  const status = useStore(canvasStore, (state) => state.status);
  const failure = useStore(canvasStore, (state) => state.failure);
  const contentHeight = useStore(canvasStore, (state) => state.contentHeight);
  const zoom = useStore(viewStore, effectiveZoom);
  const editingText = useStore(selectionStore, (state) => state.editingText !== null);
  // Replaced by 다시 시도: a new iframe (keyed by the nonce) and a new bridge.
  const [{ nonce, src }, setRuntimeFrame] = useState(newRuntimeFrame);
  // Tab can land in the frame. Focus then sits in the runtime's (cross-origin)
  // document: the iframe matches no :focus / :focus-visible and gets no focus
  // event; this window blurs with the iframe as its active element instead.
  // A text edit (double-click) also moves focus in: it takes the ring away,
  // and only a later blur into the frame (Tab) brings it back.
  const [frameFocused, setFrameFocused] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const onBlur = () =>
      setFrameFocused(
        document.activeElement === iframeRef.current &&
          selectionStore.getState().editingText === null,
      );
    const onFocus = () => setFrameFocused(false);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    const unsubscribe = selectionStore.subscribe((state, previous) => {
      if (state.editingText !== null && previous.editingText === null) setFrameFocused(false);
    });
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      unsubscribe();
    };
  }, []);
  const viewportRef = useRef<HTMLDivElement>(null);
  const frameBoxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLElement>(null);
  const hintsRef = useRef<HTMLDivElement>(null);
  const height = Math.max(CANVAS_MIN_HEIGHT, contentHeight);

  // A layout effect runs in the same task that inserts the iframe, before the
  // browser can fire its first `load`, which the bridge must count.
  useLayoutEffect(() => {
    const iframe = iframeRef.current;
    if (iframe === null) return;
    const bridge = createRuntimeBridge({
      iframe,
      nonce,
      store,
      canvasStore,
      selectedId: () => selectionStore.getState().selected.at(-1),
      onTextEditEnd: (end) => {
        commands.finishTextEdit(end);
        // The edit had focus inside the iframe: give it back to the editor page
        // so its keys (⌘Z, Delete) work again.
        if (document.activeElement === iframe) iframe.blur();
        window.focus();
      },
    });
    bridgeRef.current = bridge;
    return () => {
      bridge.dispose();
      if (bridgeRef.current === bridge) bridgeRef.current = null;
      // An edit in the old iframe can no longer end by itself.
      selectionStore.getState().setEditingText(null);
    };
  }, [store, canvasStore, nonce, commands, bridgeRef]);

  // The runtime stopped: nothing can end an edit in it.
  useEffect(() => {
    if (status !== 'ready') selectionStore.getState().setEditingText(null);
  }, [status]);

  // Fit zoom follows the visible width and the frame width.
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (viewport === null) return;
    const measure = () => viewStore.getState().setFit(fitZoom(viewport.clientWidth, current.width));
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [viewStore, current.width]);

  // The hints (empty, loading, failed) sit in the middle of the part of the
  // frame that is visible: a zoomed-out frame can be shorter than the
  // viewport, a zoomed-in one taller. Written to the DOM, not state, so
  // scrolling does not re-render the canvas.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const viewport = viewportRef.current;
    const frameBox = frameBoxRef.current;
    const hints = hintsRef.current;
    if (canvas === null || viewport === null || frameBox === null || hints === null) return;
    const place = () => {
      const area = visibleFrameArea(
        canvas.getBoundingClientRect(),
        viewport.getBoundingClientRect(),
        frameBox.getBoundingClientRect(),
      );
      // Not measured (no layout) or the frame scrolled out: the CSS default, the whole canvas.
      hints.style.right = area === null ? '' : 'auto';
      hints.style.bottom = area === null ? '' : 'auto';
      for (const side of ['left', 'top', 'width', 'height'] as const) {
        hints.style[side] = area === null ? '' : `${area[side]}px`;
      }
    };
    place();
    viewport.addEventListener('scroll', place, { passive: true });
    if (typeof ResizeObserver !== 'function') {
      return () => viewport.removeEventListener('scroll', place);
    }
    const observer = new ResizeObserver(place);
    for (const element of [canvas, viewport, frameBox]) observer.observe(element);
    return () => {
      viewport.removeEventListener('scroll', place);
      observer.disconnect();
    };
  }, []);

  // Another breakpoint: back to fitting the frame.
  const shownBreakpoint = useRef(breakpoint);
  useEffect(() => {
    if (shownBreakpoint.current === breakpoint) return;
    shownBreakpoint.current = breakpoint;
    viewStore.getState().zoomFit();
  }, [breakpoint, viewStore]);

  return (
    <main
      ref={canvasRef}
      className={styles.canvas}
      aria-label="캔버스"
      aria-busy={status === 'connecting'}
    >
      <div className={styles.labels}>
        <p className={styles.label} data-testid="canvas-label">
          {current.name} · {current.width}px
        </p>
        <p className={styles.label} data-testid="canvas-zoom">
          {Math.round(zoom * 100)}%
        </p>
      </div>
      <SurfaceBanner onExit={() => commands.exitComponent()} />
      <div className={styles.viewport} ref={viewportRef} data-testid="canvas-viewport">
        <div className={styles.stage}>
          <div
            ref={frameBoxRef}
            className={styles.frameBox}
            style={{ width: current.width * zoom, height: height * zoom }}
          >
            <div
              className={styles.frame}
              style={{
                width: current.width,
                height,
                ...(zoom !== 1 && { transform: `scale(${zoom})` }),
              }}
            >
              {/* allow-scripts only: no allow-same-origin, so the runtime gets an opaque origin. */}
              <iframe
                key={nonce}
                ref={iframeRef}
                className={styles.iframe}
                title="캔버스 미리보기"
                sandbox="allow-scripts"
                src={src}
                hidden={status === 'failed'}
                style={{ pointerEvents: editingText ? 'auto' : 'none' }}
                data-focused={frameFocused || undefined}
                data-testid="canvas-frame"
              />
              {status === 'ready' && rootId !== null && (
                <CanvasOverlay
                  rootId={rootId}
                  zoom={zoom}
                  frameRef={frameBoxRef}
                  viewportRef={viewportRef}
                  canvasStore={canvasStore}
                  commands={commands}
                  gesture={gesture}
                  editingText={editingText}
                />
              )}
            </div>
          </div>
        </div>
      </div>
      <div ref={hintsRef} className={styles.overlay} data-testid="canvas-hints">
        {status === 'failed' ? (
          <div className={styles.box} data-testid="canvas-runtime-failed" role="alert">
            <p>{FAILURE_TEXT[failure ?? 'timeout']}</p>
            <button
              type="button"
              className={styles.retry}
              onClick={() => setRuntimeFrame(newRuntimeFrame())}
            >
              다시 시도
            </button>
          </div>
        ) : (
          <>
            {isEmpty && (
              <p className={styles.empty} data-testid="canvas-empty">
                왼쪽 도구 모음에서 컴포넌트를 끌어다 놓으세요
              </p>
            )}
            {status === 'connecting' && (
              <p className={styles.loading} data-testid="canvas-runtime-loading" role="status">
                캔버스를 준비하는 중…
              </p>
            )}
          </>
        )}
      </div>
    </main>
  );
}
