// 묶음 되돌리기: the confirmation every revert goes through. It names what
// later change sets also touched and the nodes that would go with it. Modal
// like 컴포넌트로 만들기 (useModal); 취소 gets focus first.
import type { CanvasDocument, NodeId } from '@linkly/ir';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import styles from '../components/ExtractComponentDialog.module.css';
import { useModal } from '../components/useModal';
import detailStyles from './ChangeSetDetail.module.css';
import { impactTargets, type LoadedChangeSet, type RevertResult } from './changeSetHistory';
import { ImpactList } from './ImpactList';

export function RevertDialog({
  loaded,
  alsoRemoved,
  doc,
  apply,
  onClose,
}: {
  loaded: LoadedChangeSet;
  /** Nodes the revert would remove although the set never touched them (tryRevert). */
  alsoRemoved: readonly NodeId[];
  /** The current document, to name the nodes and what the conflicts share. */
  doc: CanvasDocument;
  /** Makes the change; the dialog stays open, busy, until it settles. */
  apply: () => Promise<RevertResult>;
  /** The caller removes the dialog. null: 취소 or Escape, nothing was applied. */
  onClose: (result: RevertResult | null) => void;
}) {
  const titleId = useId();
  const textId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  // Focus goes back to the button that asked.
  const [returnFocus] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const { markClosing, backdropProps, dialogProps } = useModal();

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  const close = (result: RevertResult | null) => {
    markClosing();
    onClose(result);
    if (returnFocus?.isConnected) returnFocus.focus();
  };
  const cancel = () => {
    if (!busy) close(null);
  };
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    close(await apply());
  };

  const { set, conflicts, before, after } = loaded;
  const risky = conflicts.length > 0 || alsoRemoved.length > 0;
  const removedImpact = { nodes: [...alsoRemoved], components: [], tokens: [], packs: [] };
  return createPortal(
    <div className={styles.backdrop} data-testid="revert-dialog-backdrop" {...backdropProps}>
      <div
        {...dialogProps(cancel)}
        className={styles.dialog}
        aria-labelledby={titleId}
        aria-describedby={textId}
        data-testid="revert-dialog"
      >
        <div className={styles.form}>
          <h2 id={titleId} className={styles.title}>
            묶음 되돌리기
          </h2>
          <div id={textId}>
            <p className={styles.message}>이 묶음의 변경 {set.opCount}개를 되돌립니다</p>
            {conflicts.length > 0 && (
              <p className={styles.message}>
                이후 묶음 {conflicts.length}개가 같은 대상을 고쳤습니다. 되돌리면 그 변경이 사라질
                수 있습니다
              </p>
            )}
          </div>
          {conflicts.length > 0 && (
            <ul className={styles.overrides} aria-label="충돌하는 묶음">
              {conflicts.map((conflict) => (
                <li
                  key={conflict.set.id}
                  className={detailStyles.conflict}
                  data-testid="revert-conflict"
                >
                  <p className={detailStyles.conflictName}>{conflict.set.name}</p>
                  <ImpactList targets={impactTargets(conflict.shared, doc, [after, before])} />
                </li>
              ))}
            </ul>
          )}
          {alsoRemoved.length > 0 && (
            <div data-testid="revert-also-removed">
              <h3 className={detailStyles.conflictName}>
                함께 지워지는 노드 {alsoRemoved.length}개
              </h3>
              <div className={styles.overrides}>
                <ImpactList targets={impactTargets(removedImpact, doc)} />
              </div>
            </div>
          )}
          <div className={styles.actions}>
            <button
              ref={cancelRef}
              type="button"
              className={`${styles.button} ${detailStyles.waitable}`}
              aria-disabled={busy}
              onClick={cancel}
            >
              취소
            </button>
            <button
              type="button"
              className={`${styles.primary} ${detailStyles.waitable}`}
              aria-disabled={busy}
              onClick={() => void confirm()}
            >
              {busy ? '되돌리는 중…' : risky ? '그래도 되돌리기' : '되돌리기'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
