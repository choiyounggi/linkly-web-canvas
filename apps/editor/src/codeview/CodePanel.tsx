import type { CanvasDocument } from '@linkly/ir';
import { useEffect, useRef, useState } from 'react';
import { firstRootId } from '../canvas/runtimeBridge';
import { nodeLabel } from '../model/nodeModel';
import { selectionStore } from '../selection/selectionStore';
import { useEditorStore } from '../store';
import type { CodegenClient } from './codegenClient';
import { errorText } from './errorText';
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
      <p className={styles.errorTitle}>{errorText(error.code)}</p>
      <code className={styles.errorMessage} data-testid="codeview-error-detail">
        {error.message}
      </code>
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

/** The page the canvas shows (the editor has no page switcher yet: the first page). */
const shownPageId = (doc: CanvasDocument): string | undefined => {
  const root = firstRootId(doc);
  return Object.values(doc.pages).find((page) => page.root === root)?.id;
};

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
  const currentItem = useRef<HTMLButtonElement>(null);
  const files = result?.files ?? [];
  const pageId = shownPageId(doc);
  const file = shownFile(files, selected, pageId === undefined ? undefined : result?.views[pageId]);

  // Keep the open file's row in sight when the result or the choice changes.
  useEffect(() => {
    currentItem.current?.scrollIntoView?.({ block: 'nearest' });
  }, [result, file?.path]);

  if (blocked !== null) {
    return (
      <p className={styles.blocked} data-testid="codeview-blocked">
        {BLOCK_TEXT[blocked]}
      </p>
    );
  }

  // A file the newest result no longer has: fall back to the first file, and stay there.
  if (selected !== null && result !== null && !files.some((item) => item.path === selected)) {
    setSelected(files[0]?.path ?? null);
  }

  return (
    <div className={styles.panel}>
      <p className={styles.status} aria-live="polite" data-testid="codeview-status">
        {pending ? '생성 중…' : ''}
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
                  ref={item === file ? currentItem : undefined}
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
