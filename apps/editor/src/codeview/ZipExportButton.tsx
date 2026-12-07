import { useState } from 'react';
import { useEditingAllowed } from '../shell/editingAllowed';
import { useEditorStoreApi } from '../store';
import type { CodegenClient } from './codegenClient';
import styles from './ZipExportButton.module.css';

export const ZIP_FILE_NAME = 'linkly-app.zip';

/** Hands `zip` to the browser as a download named `linkly-app.zip`. */
export function downloadZip(zip: Uint8Array): void {
  const url = URL.createObjectURL(
    new Blob([zip as Uint8Array<ArrayBuffer>], { type: 'application/zip' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = ZIP_FILE_NAME;
  document.body.append(link);
  link.click();
  link.remove();
  // The download has started from the click; the URL is not needed after this task.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** "zip 내보내기": the whole project as linkly-app.zip, made by the code generator Worker. */
export function ZipExportButton({
  client,
  save = downloadZip,
}: {
  client: CodegenClient;
  save?: (zip: Uint8Array) => void;
}) {
  const store = useEditorStoreApi();
  const editingAllowed = useEditingAllowed();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const exportZip = async () => {
    setBusy(true);
    setError(null);
    const outcome = await client.zip(store.getState().doc);
    setBusy(false);
    if (outcome.ok) save(outcome.zip);
    else setError(outcome.error.message);
  };

  return (
    <div className={styles.wrap}>
      {error !== null && (
        <p className={styles.error} role="alert" title={error} data-testid="zip-export-error">
          {error}
        </p>
      )}
      <button
        type="button"
        className={styles.button}
        disabled={busy || !editingAllowed}
        onClick={() => void exportZip()}
      >
        {busy ? '내보내는 중…' : 'zip 내보내기'}
      </button>
    </div>
  );
}
