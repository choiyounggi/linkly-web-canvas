import type { CanvasDocument } from '@linkly/ir';
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { canvasStore, packDataLoading } from '../canvas/canvasStore';
import { nodeLabel } from '../model/nodeModel';
import { selectionStore } from '../selection/selectionStore';
import { PAGE_SURFACE, surfaceIn, surfaceRootId, useEditorStore } from '../store';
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
  packs: '팩을 불러오는 중입니다',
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

/** The page the canvas shows on the page surface (no page switcher yet: the first page). */
const shownPageId = (doc: CanvasDocument): string | undefined => {
  const root = surfaceRootId(doc, PAGE_SURFACE);
  return Object.values(doc.pages).find((page) => page.root === root)?.id;
};

/** The file codegen makes for local component `name`. */
export const componentFilePath = (name: string): string => `src/components/${name}/${name}.tsx`;

export const COMPONENT_NOT_GENERATED =
  '이 컴포넌트는 페이지에서 쓰이지 않아 코드가 만들어지지 않았습니다';

/** The selected path, else the first default that exists, else the first file. */
function shownFile(
  files: readonly CodeFile[],
  selected: string | null,
  defaults: readonly (string | undefined)[],
): CodeFile | undefined {
  const byPath = (path: string | undefined) => files.find((file) => file.path === path);
  if (selected !== null) return byPath(selected) ?? files[0];
  for (const path of defaults) {
    const found = byPath(path);
    if (found !== undefined) return found;
  }
  return files[0];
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
  const surface = useEditorStore((state) => surfaceIn(state.doc, state.surface));
  // The packs the canvas loaded: their components can be generated too.
  const packs = useStore(canvasStore, (state) => state.loadedPackData);
  // Until a pinned pack's data arrives (an upgrade too), its nodes would fail as not pinned.
  const packsLoading = useStore(canvasStore, packDataLoading);
  const shownBlock = blocked ?? (packsLoading ? 'packs' : null);
  const { result, error, pending } = useCodeGeneration(
    client,
    doc,
    active && shownBlock === null,
    packs,
  );
  const [selected, setSelected] = useState<string | null>(null);
  const currentItem = useRef<HTMLButtonElement>(null);
  const files = result?.files ?? [];
  const pageId = shownPageId(doc);
  const pageView = pageId === undefined ? undefined : result?.views[pageId];
  const component = surface.kind === 'component' ? doc.components[surface.id] : undefined;
  const componentPath = component === undefined ? undefined : componentFilePath(component.name);
  const file = shownFile(files, selected, [componentPath, pageView]);
  // Codegen only writes components the pages use.
  const notGenerated =
    componentPath !== undefined &&
    result !== null &&
    !files.some((item) => item.path === componentPath);

  // Keep the open file's row in sight when the result or the choice changes.
  useEffect(() => {
    currentItem.current?.scrollIntoView?.({ block: 'nearest' });
  }, [result, file?.path]);

  if (shownBlock !== null) {
    return (
      <p className={styles.blocked} data-testid="codeview-blocked">
        {BLOCK_TEXT[shownBlock]}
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
        {pending ? '생성 중…' : notGenerated ? COMPONENT_NOT_GENERATED : ''}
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
