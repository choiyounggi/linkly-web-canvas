import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { canvasStore as defaultCanvasStore, type CanvasStore } from '../canvas/canvasStore';
import { createRuntimeBridge, firstRootId } from '../canvas/runtimeBridge';
import { canvasRuntimeUrl } from '../canvas/runtimeUrl';
import { useEditorStore, useEditorStoreApi } from '../store';
import { BREAKPOINTS, type BreakpointId } from './breakpoints';
import styles from './CanvasArea.module.css';

/** The iframe is never shorter than this, so an empty page still has room to drop into. */
export const CANVAS_MIN_HEIGHT = 600;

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
  const contentHeight = useStore(canvasStore, (state) => state.contentHeight);
  // Bumped by 다시 시도: a new iframe and a new bridge.
  const [attempt, setAttempt] = useState(0);
  const [src] = useState(() =>
    canvasRuntimeUrl(
      import.meta.env['VITE_CANVAS_RUNTIME_URL'] as string | undefined,
      window.location.origin,
    ),
  );
  const iframeRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (iframe === null) return;
    const bridge = createRuntimeBridge({ iframe, store, canvasStore });
    return () => bridge.dispose();
  }, [store, canvasStore, attempt]);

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
              key={attempt}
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
            <p>캔버스를 불러오지 못했습니다</p>
            <button type="button" className={styles.retry} onClick={() => setAttempt((n) => n + 1)}>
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
