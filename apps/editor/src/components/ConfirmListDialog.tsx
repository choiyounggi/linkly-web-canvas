// A confirmation that lists the instances a change resets before it is made:
// 노출 해제 and removing a variant axis or option. Modal like 컴포넌트로
// 만들기 (useModal); 취소 gets focus first. Without `onConfirm` it only
// informs (a token that cannot be deleted): one 닫기 button.
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { OVERRIDE_LIST_MAX, type Override } from './componentManage';
import styles from './ExtractComponentDialog.module.css';
import { useModal } from './useModal';

export function ConfirmListDialog({
  testId,
  title,
  message,
  detail,
  items,
  confirmLabel,
  onConfirm,
  onCancel,
  onItemClick,
}: {
  /** Prefix of the test ids: `<testId>-dialog`, `-dialog-backdrop`, `-overrides`, `-override`, `-more`. */
  testId: string;
  title: string;
  message: string;
  /** A second sentence under `message`, part of the dialog's description. */
  detail?: string;
  /** Listed up to OVERRIDE_LIST_MAX, then "외 N곳". */
  items: readonly Override[];
  /** With onConfirm: the confirm button's label. */
  confirmLabel?: string;
  /** The caller sends the op and closes the dialog. Omitted: no confirm button, and 취소 reads 닫기. */
  onConfirm?: () => void;
  /** 취소 (닫기) or Escape: the caller closes the dialog. */
  onCancel: () => void;
  /** Makes each row a button; the caller closes the dialog and shows that item's place. */
  onItemClick?: (id: string) => void;
}) {
  const titleId = useId();
  const textId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Focus goes back where it was (the button that asked) on 취소 / Escape.
  const [returnFocus] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const { markClosing, backdropProps, dialogProps } = useModal();

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  const cancel = () => {
    markClosing();
    onCancel();
    if (returnFocus?.isConnected) returnFocus.focus();
  };
  const confirm = () => {
    markClosing();
    onConfirm?.();
  };
  const pickItem = (id: string) => {
    markClosing();
    onItemClick?.(id);
  };

  const shown = items.slice(0, OVERRIDE_LIST_MAX);
  const more = items.length - shown.length;
  return createPortal(
    <div className={styles.backdrop} data-testid={`${testId}-dialog-backdrop`} {...backdropProps}>
      <div
        {...dialogProps(cancel)}
        className={styles.dialog}
        aria-labelledby={titleId}
        aria-describedby={textId}
        data-testid={`${testId}-dialog`}
      >
        <div className={styles.form}>
          <h2 id={titleId} className={styles.title}>
            {title}
          </h2>
          <div id={textId}>
            <p className={styles.message}>{message}</p>
            {detail !== undefined && (
              <p className={styles.message} data-testid={`${testId}-detail`}>
                {detail}
              </p>
            )}
          </div>
          {shown.length > 0 && (
            <ul className={styles.overrides} data-testid={`${testId}-overrides`}>
              {shown.map((item) => {
                const cells = (
                  <>
                    <span className={styles.overridePlace}>{item.place}</span>
                    <span className={styles.overrideLayer}>{item.layer}</span>
                    <span className={styles.preview}>{item.value}</span>
                  </>
                );
                return (
                  <li key={item.id} className={styles.override} data-testid={`${testId}-override`}>
                    {onItemClick === undefined ? (
                      cells
                    ) : (
                      <button
                        type="button"
                        className={styles.overrideButton}
                        onClick={() => pickItem(item.id)}
                      >
                        {cells}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {more > 0 && (
            <p className={styles.hint} data-testid={`${testId}-more`}>
              외 {more}곳
            </p>
          )}
          <div className={styles.actions}>
            <button ref={cancelRef} type="button" className={styles.button} onClick={cancel}>
              {onConfirm === undefined ? '닫기' : '취소'}
            </button>
            {onConfirm !== undefined && (
              <button type="button" className={styles.primary} onClick={confirm}>
                {confirmLabel}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
