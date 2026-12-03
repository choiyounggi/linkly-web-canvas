import { useLayoutEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import {
  canvasStore as defaultCanvasStore,
  type CanvasStore,
  type RuntimeFailure,
} from '../canvas/canvasStore';
import { createRuntimeBridge, firstRootId } from '../canvas/runtimeBridge';
import { canvasRuntimeUrl, newNonce } from '../canvas/runtimeUrl';
import { useEditorStore, useEditorStoreApi } from '../store';
import { BREAKPOINTS, type BreakpointId } from './breakpoints';
import styles from './CanvasArea.module.css';

/** The iframe is never shorter than this, so an empty page still has room to drop into. */
export const CANVAS_MIN_HEIGHT = 600;

const FAILURE_TEXT: Record<RuntimeFailure, string> = {
  timeout: '캔버스를 불러오지 못했습니다',
  rejectedLoad: '캔버스를 불러오지 못했습니다',
  navigated: '캔버스가 예기치 않게 다시 열렸습니다',
};

/** Every iframe gets its own one-time nonce, carried in its URL. */
function newRuntimeFrame(): { nonce: string; src: string } {
  const nonce = newNonce();
  const configured = import.meta.env['VITE_CANVAS_RUNTIME_URL'] as string | undefined;
  return { nonce, src: canvasRuntimeUrl(configured, window.location.origin, nonce) };
}

export function CanvasArea({
  breakpoint,
  canvasStore = defaultCanvasStore,
}: {
  breakpoint: BreakpointId;
  canvasStore?: CanvasStore;
}) {
  const current = BREAKPOINTS.find((item) => item.id === breakpoint) ?? BREAKPOINTS[0];
  const store = useEditorStoreApi();
  const isEmpty = useEditorStore((state) => {
    const root = firstRootId(state.doc);
    return root === null || (state.doc.nodes[root]?.children.length ?? 0) === 0;
  });
  const status = useStore(canvasStore, (state) => state.status);
  const failure = useStore(canvasStore, (state) => state.failure);
  const contentHeight = useStore(canvasStore, (state) => state.contentHeight);
  // Replaced by 다시 시도: a new iframe (keyed by the nonce) and a new bridge.
  const [{ nonce, src }, setRuntimeFrame] = useState(newRuntimeFrame);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  // A layout effect runs in the same task that inserts the iframe, before the
  // browser can fire its first `load`, which the bridge must count.
  useLayoutEffect(() => {
    const iframe = iframeRef.current;
    if (iframe === null) return;
    const bridge = createRuntimeBridge({ iframe, nonce, store, canvasStore });
    return () => bridge.dispose();
  }, [store, canvasStore, nonce]);

  return (
    <main className={styles.canvas} aria-label="캔버스" aria-busy={status === 'connecting'}>
      <p className={styles.label} data-testid="canvas-label">
        {current.name} · {current.width}px
      </p>
      <div className={styles.viewport}>
        <div className={styles.stage}>
          <div
            className={styles.frame}
            style={{ width: current.width, height: Math.max(CANVAS_MIN_HEIGHT, contentHeight) }}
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
              data-testid="canvas-frame"
            />
          </div>
        </div>
      </div>
      <div className={styles.overlay}>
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
