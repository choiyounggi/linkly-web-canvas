// The 팩 업그레이드 dialog (T4.8): the versions, the nodes the new version
// changes and what happens to each, then 업그레이드 or 취소. Modal like
// 컴포넌트로 만들기 (useModal). Clicking a row selects that node and keeps the
// dialog open. Shown by "팩 추가" and, stacked on its dialog, "컴포넌트 등록".
import { upgradeImpact } from '@linkly/registry';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import frame from '../components/ExtractComponentDialog.module.css';
import { useModal } from '../components/useModal';
import { selectionStore } from '../selection/selectionStore';
import { useEditorStoreApi } from '../store';
import {
  impactRows,
  NO_IMPACT_TEXT,
  removedBlockText,
  removedComponentNodes,
  type ImpactRow,
  type UpgradePlan,
} from './packUpgrade';
import styles from './PackUpgradeDialog.module.css';

export const UPGRADE_TITLE = '팩 업그레이드';

export function PackUpgradeDialog({
  plan,
  busy = false,
  failure = null,
  inline = false,
  onConfirm,
  onCancel,
}: {
  plan: UpgradePlan;
  /** The upgrade is on its way: 업그레이드 waits. */
  busy?: boolean;
  /** Why the last 업그레이드 was refused. */
  failure?: string | null;
  /**
   * Rendered where it is instead of in document.body: inside another modal
   * dialog (컴포넌트 등록), whose focus trap must see this one as its own.
   */
  inline?: boolean;
  /** 업그레이드 while nothing blocks it; the caller sends it and closes the dialog. */
  onConfirm: () => void;
  /** 취소 or Escape: the caller closes the dialog. */
  onCancel: () => void;
}) {
  const editor = useEditorStoreApi();
  const titleId = useId();
  const versionsId = useId();
  const blockId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { markClosing, backdropProps, dialogProps } = useModal();
  // Focus goes back where it was (the button that asked) on 취소 / Escape.
  const [returnFocus] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  // Read once: the dialog is modal, so the document does not change under it.
  const [doc] = useState(() => editor.getState().doc);
  const { rows, blocked } = useMemo(() => {
    const impact = upgradeImpact(doc, plan.id, plan.diff);
    return { rows: impactRows(doc, impact, plan.after), blocked: removedComponentNodes(impact) };
  }, [doc, plan]);

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  const cancel = () => {
    markClosing();
    onCancel();
    if (returnFocus?.isConnected) returnFocus.focus();
  };
  const disabled = blocked > 0 || busy;
  const confirm = () => {
    if (disabled) return;
    onConfirm();
  };
  const show = (row: ImpactRow) => {
    // setSurface refuses during a transaction or when the component is gone.
    if (editor.getState().setSurface(row.surface)) {
      selectionStore.getState().select([row.nodeId], 'replace');
    }
  };

  const body: ReactNode = (
    <div className={frame.backdrop} data-testid="pack-upgrade-dialog-backdrop" {...backdropProps}>
      <div
        {...dialogProps(cancel)}
        className={frame.dialog}
        aria-labelledby={titleId}
        aria-describedby={versionsId}
        data-testid="pack-upgrade-dialog"
      >
        <div className={frame.form}>
          <h2 id={titleId} className={frame.title}>
            {UPGRADE_TITLE}
          </h2>
          <p id={versionsId} className={styles.versions} data-testid="pack-upgrade-versions">
            {plan.label} {plan.from} → {plan.to}
          </p>
          {rows.length === 0 ? (
            <p className={frame.hint} data-testid="pack-upgrade-empty">
              {NO_IMPACT_TEXT}
            </p>
          ) : (
            <ul className={styles.rows} aria-label="영향받는 노드" data-testid="pack-upgrade-rows">
              {rows.map((row) => (
                <li key={row.nodeId} className={styles.row} data-testid="pack-upgrade-row">
                  <button type="button" className={styles.rowButton} onClick={() => show(row)}>
                    <span className={styles.name}>{row.name}</span>
                    <span className={styles.place}>{row.place}</span>
                    <ul className={styles.problems}>
                      {row.problems.map((text) => (
                        <li key={text}>{text}</li>
                      ))}
                    </ul>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {blocked > 0 && (
            <p id={blockId} className={styles.blocked} data-testid="pack-upgrade-blocked">
              {removedBlockText(blocked)}
            </p>
          )}
          {failure !== null && (
            <p className={frame.alert} role="alert" data-testid="pack-upgrade-error">
              {failure}
            </p>
          )}
          <div className={frame.actions}>
            <button ref={cancelRef} type="button" className={frame.button} onClick={cancel}>
              취소
            </button>
            {/* aria-disabled, not disabled: a disabled button drops focus out of the dialog. */}
            <button
              type="button"
              className={`${frame.primary} ${styles.primary}`}
              aria-disabled={disabled || undefined}
              aria-busy={busy || undefined}
              aria-describedby={blocked > 0 ? blockId : undefined}
              onClick={confirm}
            >
              업그레이드
            </button>
          </div>
        </div>
      </div>
    </div>
  );
  return inline ? body : createPortal(body, document.body);
}
