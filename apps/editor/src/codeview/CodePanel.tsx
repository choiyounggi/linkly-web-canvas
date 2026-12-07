import { useState } from 'react';
import { nodeLabel } from '../model/nodeModel';
import { selectionStore } from '../selection/selectionStore';
import { useEditorStore } from '../store';
import type { CodegenClient } from './codegenClient';
import type { CodegenFailure, CodeFile } from './protocol';
import { useCodeGeneration } from './useCodeGeneration';
import styles from './CodePanel.module.css';

/** Why the project cannot be generated now: it is loading, or it failed to load. */
export type CodePanelBlock = 'loading' | 'failed' | null;

const BLOCK_TEXT = {
  loading: '프로젝트를 불러오는 중입니다',
  failed: '문서를 불러오지 못했습니다.',
} as const;

function ErrorBox({ error }: { error: CodegenFailure }) {
  const node = useEditorStore(({ doc }) =>
    error.nodeId !== undefined && Object.hasOwn(doc.nodes, error.nodeId)
      ? doc.nodes[error.nodeId]
      : undefined,
  );
  return (
    <div className={styles.error} role="alert" data-testid="codeview-error">
      <p className={styles.errorTitle}>코드를 만들지 못했습니다</p>
      <p className={styles.errorMessage}>{error.message}</p>
      {error.nodeId !== undefined &&
        (node === undefined ? (
          <p className={styles.errorNode} data-testid="codeview-error-node">
            원인 노드: {error.nodeId} (지워짐)
          </p>
        ) : (
          <div className={styles.errorNodeRow}>
            <p className={styles.errorNode} data-testid="codeview-error-node">
              원인 노드: {nodeLabel(node)}
            </p>
            <button
              type="button"
              className={styles.select}
              onClick={() => selectionStore.getState().select([node.id])}
            >
              캔버스에서 선택
            </button>
          </div>
        ))}
    </div>
  );
}

/** The selected path, the page's view, or the first file. */
function shownFile(
  files: readonly CodeFile[],
  selected: string | null,
  view: string | undefined,
): CodeFile | undefined {
  const byPath = (path: string | undefined) => files.find((file) => file.path === path);
  return byPath(selected ?? view) ?? files[0];
}

/**
 * The generated project, read-only: the file list (path order) and the chosen
 * file's text. Generates while `active` and not `blocked`.
 */
export function CodePanel({
  client,
  active,
  blocked,
}: {
  client: CodegenClient;
  active: boolean;
  blocked: CodePanelBlock;
}) {
  const doc = useEditorStore((state) => state.doc);
  const { result, error, pending } = useCodeGeneration(client, doc, active && blocked === null);
  const [selected, setSelected] = useState<string | null>(null);

  if (blocked !== null) {
    return (
      <p className={styles.blocked} data-testid="codeview-blocked">
        {BLOCK_TEXT[blocked]}
      </p>
    );
  }

  const files = result?.files ?? [];
  // A file the newest result no longer has: fall back to the first file.
  if (selected !== null && result !== null && !files.some((file) => file.path === selected)) {
    setSelected(files[0]?.path ?? null);
  }
  const firstPage = Object.keys(doc.pages)[0];
  const file = shownFile(
    files,
    selected,
    firstPage === undefined ? undefined : result?.views[firstPage],
  );
  const waiting = pending || (result === null && error === null);

  return (
    <div className={styles.panel}>
      <p className={styles.status} aria-live="polite" data-testid="codeview-status">
        {waiting ? '생성 중…' : ''}
      </p>
      {error !== null && <ErrorBox error={error} />}
      {result !== null && (
        <>
          {error !== null && (
            <p className={styles.previous} data-testid="codeview-previous">
              이전 결과
            </p>
          )}
          <ul className={styles.files} aria-label="생성된 파일">
            {files.map((item) => (
              <li key={item.path}>
                <button
                  type="button"
                  className={styles.file}
                  data-testid="codeview-file"
                  aria-current={item === file ? 'true' : undefined}
                  onClick={() => setSelected(item.path)}
                >
                  <span className={styles.path}>{item.path}</span>
                  {item.kind === 'developer' && <span className={styles.tag}>개발자 파일</span>}
                </button>
              </li>
            ))}
          </ul>
          {file !== undefined && (
            <pre
              className={styles.code}
              data-testid="codeview-content"
              data-path={file.path}
              aria-label={`${file.path} 내용`}
              tabIndex={0}
            >
              <code>{file.content}</code>
            </pre>
          )}
        </>
      )}
    </div>
  );
}
