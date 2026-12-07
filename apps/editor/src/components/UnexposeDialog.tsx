// 노출 해제 confirmation: shown before a value stops being exposed while some
// instances override it, listing those instances (their values go back to
// the component's). Modal like 컴포넌트로 만들기 (useModal).
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { OVERRIDE_LIST_MAX, type Override } from './componentManage';
import styles from './ExtractComponentDialog.module.css';
import { useModal } from './useModal';

export function UnexposeDialog({
  propName,
  overrides,
  onConfirm,
  onCancel,
}: {
  propName: string;
  overrides: readonly Override[];
  /** 해제: the caller sends the op and closes the dialog. */
  onConfirm: () => void;
  /** 취소 or Escape: the caller closes the dialog. */
  onCancel: () => void;
}) {
  const titleId = useId();
  const textId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Focus goes back where it was (the row's 노출 해제) on 취소 / Escape.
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
    onConfirm();
  };

  const shown = overrides.slice(0, OVERRIDE_LIST_MAX);
  const more = overrides.length - shown.length;
  return createPortal(
    <div className={styles.backdrop} data-testid="unexpose-dialog-backdrop" {...backdropProps}>
      <div
        {...dialogProps(cancel)}
        className={styles.dialog}
        aria-labelledby={titleId}
        aria-describedby={textId}
        data-testid="unexpose-dialog"
      >
        <div className={styles.form}>
          <h2 id={titleId} className={styles.title}>
            {propName} 노출 해제
          </h2>
          <p id={textId} className={styles.message}>
            이 값을 덮어쓴 인스턴스 {overrides.length}곳의 값이 원본 값으로 돌아갑니다
          </p>
          <ul className={styles.overrides} data-testid="unexpose-overrides">
            {shown.map((override) => (
              <li key={override.id} className={styles.override} data-testid="unexpose-override">
                <span className={styles.overridePlace}>{override.place}</span>
                <span className={styles.overrideLayer}>{override.layer}</span>
                <span className={styles.preview}>{override.value}</span>
              </li>
            ))}
          </ul>
          {more > 0 && (
            <p className={styles.hint} data-testid="unexpose-more">
              외 {more}곳
            </p>
          )}
          <div className={styles.actions}>
            <button ref={cancelRef} type="button" className={styles.button} onClick={cancel}>
              취소
            </button>
            <button type="button" className={styles.primary} onClick={confirm}>
              해제
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
