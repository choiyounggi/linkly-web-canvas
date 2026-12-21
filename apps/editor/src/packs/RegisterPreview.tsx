// The 컴포넌트 등록 preview: a second canvas runtime iframe that draws a
// throwaway document through its own bridge, editor store and canvas store.
// It uses only the runtime's existing messages (load, loadPacks), fetches the
// pack's files like the canvas (packFiles.ts), and never touches the
// project's document, its undo history or the canvas store.
import type { CanvasDocument } from '@linkly/ir';
import { useLayoutEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { createCanvasStore } from '../canvas/canvasStore';
import { packFailureText } from '../canvas/packFiles';
import { createRuntimeBridge } from '../canvas/runtimeBridge';
import { newRuntimeFrame } from '../canvas/runtimeUrl';
import { PROJECT_PACK_ID } from '../palette/paletteSource';
import { createEditorStore } from '../store';
import styles from './ComponentRegisterDialog.module.css';

export const PREVIEW_MIN_HEIGHT = 160;
export const PREVIEW_FAILED_TEXT = '미리보기를 불러오지 못했습니다';

export function RegisterPreview({ doc }: { doc: CanvasDocument }) {
  // One store pair per preview document; the dialog keys this component by build.
  const [editor] = useState(() => createEditorStore({ doc }));
  const [canvas] = useState(createCanvasStore);
  const [{ nonce, src }] = useState(newRuntimeFrame);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const status = useStore(canvas, (state) => state.status);
  const pack = useStore(canvas, (state) => state.packs[PROJECT_PACK_ID]);
  const contentHeight = useStore(canvas, (state) => state.contentHeight);

  // Before the iframe's first load, as in CanvasArea: the bridge counts loads.
  useLayoutEffect(() => {
    const iframe = iframeRef.current;
    if (iframe === null) return;
    const bridge = createRuntimeBridge({ iframe, nonce, store: editor, canvasStore: canvas });
    return () => bridge.dispose();
  }, [editor, canvas, nonce]);

  return (
    <div className={styles.previewBox}>
      {status === 'failed' && (
        <p role="alert" className={styles.alert}>
          {PREVIEW_FAILED_TEXT}
        </p>
      )}
      {pack?.state === 'failed' && (
        <p role="alert" className={styles.alert}>
          {packFailureText(PROJECT_PACK_ID, pack.message ?? '')}
        </p>
      )}
      {/* allow-scripts only, like the canvas: the runtime gets an opaque origin. */}
      <iframe
        ref={iframeRef}
        className={styles.previewFrame}
        title="컴포넌트 미리보기"
        sandbox="allow-scripts"
        src={src}
        tabIndex={-1}
        style={{ height: Math.max(PREVIEW_MIN_HEIGHT, contentHeight) }}
        data-testid="register-preview-frame"
        data-pack-state={pack?.state}
      />
    </div>
  );
}
