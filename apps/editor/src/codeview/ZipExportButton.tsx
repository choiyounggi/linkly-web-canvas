import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { canvasStore, packDataLoading } from '../canvas/canvasStore';
import { useEditingAllowed } from '../shell/editingAllowed';
import { useEditorStore, useEditorStoreApi } from '../store';
import type { CodegenClient } from './codegenClient';
import { errorText } from './errorText';
import type { CodegenFailure } from './protocol';
import styles from './ZipExportButton.module.css';

export const ZIP_FILE_NAME = 'linkly-app.zip';
export const PACKS_LOADING_TITLE = '팩을 불러오는 중입니다';

/**
 * How long a download's Blob URL is kept. Firefox and Safari can still be
 * reading it after the click returns; 40 s is FileSaver.js's value.
 */
export const ZIP_URL_LIFETIME_MS = 40_000;

/** Hands `zip` to the browser as a download named `linkly-app.zip`; returns what frees its URL. */
export function downloadZip(zip: Uint8Array): () => void {
  const url = URL.createObjectURL(
    new Blob([zip as Uint8Array<ArrayBuffer>], { type: 'application/zip' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = ZIP_FILE_NAME;
  document.body.append(link);
  link.click();
  link.remove();
  return () => URL.revokeObjectURL(url);
}

/** "zip 내보내기": the whole project as linkly-app.zip, made by the code generator Worker. */
export function ZipExportButton({
  client,
  save = downloadZip,
}: {
  client: CodegenClient;
  /** Starts the download; what it returns is called ZIP_URL_LIFETIME_MS later, or on unmount. */
  save?: (zip: Uint8Array) => (() => void) | void;
}) {
  const store = useEditorStoreApi();
  const viewing = useEditorStore((state) => state.viewing !== null);
  // Editing is also off while a past version is shown, but that one can be exported.
  const exportable = useEditingAllowed() || viewing;
  // A pinned pack without loaded data (an upgrade on its way) would fail the zip as not pinned.
  const packsLoading = useStore(canvasStore, packDataLoading);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<CodegenFailure | null>(null);
  const releases = useRef(new Map<ReturnType<typeof setTimeout>, () => void>());

  // Unmounting frees the URLs still held right away.
  useEffect(() => {
    const held = releases.current;
    return () => {
      for (const [timer, release] of held) {
        clearTimeout(timer);
        release();
      }
      held.clear();
    };
  }, []);

  const exportZip = async () => {
    setBusy(true);
    setError(null);
    const outcome = await client.zip(store.getState().doc, canvasStore.getState().loadedPackData);
    setBusy(false);
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    const release = save(outcome.zip);
    if (typeof release !== 'function') return;
    const timer = setTimeout(() => {
      releases.current.delete(timer);
      release();
    }, ZIP_URL_LIFETIME_MS);
    releases.current.set(timer, release);
  };

  return (
    <div className={styles.wrap}>
      {error !== null && (
        <p
          className={styles.error}
          role="alert"
          title={error.message}
          data-testid="zip-export-error"
        >
          {errorText(error.code)}
        </p>
      )}
      <button
        type="button"
        className={styles.button}
        disabled={busy || !exportable || packsLoading}
        title={packsLoading ? PACKS_LOADING_TITLE : undefined}
        onClick={() => void exportZip()}
      >
        {busy ? '내보내는 중…' : 'zip 내보내기'}
      </button>
    </div>
  );
}
