// What a change set did to the generated code: both documents go through the
// code generator and the files that differ are listed, changed ones with a
// unified diff.
import type { CanvasDocument } from '@linkly/ir';
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { canvasStore, packDataLoading } from '../canvas/canvasStore';
import type { CodegenClient } from './codegenClient';
import { errorText } from './errorText';
import { diffFiles, type FileDiff } from './fileDiff';
import styles from './ProjectDiff.module.css';
import type { CodegenFailure } from './protocol';

const STATUS_LABELS: Record<FileDiff['status'], string> = {
  added: '추가',
  removed: '삭제',
  changed: '변경',
};

export function ProjectDiff({
  client,
  before,
  after,
}: {
  /** One nothing else generates with: a newer request would drop this one's. */
  client: CodegenClient;
  before: CanvasDocument;
  after: CanvasDocument;
}) {
  const packs = useStore(canvasStore, (state) => state.loadedPackData);
  // Until a pinned pack's data arrives, its nodes would fail as not pinned.
  const packsLoading = useStore(canvasStore, packDataLoading);
  /** The last comparison; kept while a newer one runs. */
  const [result, setResult] = useState<
    { files: FileDiff[]; error: null } | { files: null; error: CodegenFailure } | null
  >(null);

  useEffect(() => {
    if (packsLoading) return;
    let stale = false;
    const compare = async () => {
      const old = await client.generate(before, packs);
      if (stale || old === null) return;
      if (!old.ok) {
        setResult({ files: null, error: old.error });
        return;
      }
      const now = await client.generate(after, packs);
      if (stale || now === null) return;
      setResult(
        now.ok
          ? { files: diffFiles(old.files, now.files), error: null }
          : { files: null, error: now.error },
      );
    };
    void compare();
    return () => {
      stale = true;
    };
  }, [client, before, after, packs, packsLoading]);

  if (result === null) {
    return (
      <p className={styles.note} data-testid="project-diff-loading">
        코드를 비교하는 중…
      </p>
    );
  }
  if (result.error !== null) {
    return (
      <div role="alert" className={styles.alert} data-testid="project-diff-error">
        <p>{errorText(result.error.code)}</p>
        <code className={styles.detail}>{result.error.message}</code>
      </div>
    );
  }
  if (result.files.length === 0) {
    return (
      <p className={styles.note} data-testid="project-diff-empty">
        생성 코드가 바뀌지 않았습니다
      </p>
    );
  }
  return (
    <ul className={styles.files} aria-label="바뀐 파일">
      {result.files.map((file) => (
        <li
          key={file.path}
          className={styles.file}
          data-testid="project-diff-file"
          data-path={file.path}
          data-status={file.status}
        >
          <p className={styles.fileHead}>
            <span className={styles.path}>{file.path}</span>
            <span className={styles.status}>{STATUS_LABELS[file.status]}</span>
          </p>
          {file.lines.length > 0 && (
            <pre className={styles.code} tabIndex={0} aria-label={`${file.path} 변경 내용`}>
              <code className={styles.lines}>
                {file.lines.map((line, index) => (
                  <span key={index} className={styles.line} data-kind={line.kind}>
                    {line.text}
                    {'\n'}
                  </span>
                ))}
              </code>
            </pre>
          )}
        </li>
      ))}
    </ul>
  );
}
