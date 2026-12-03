import type { PersistenceState, SaveStatus as SaveStatusValue } from './persistence';
import styles from './SaveStatus.module.css';

export const SAVE_STATUS_LABELS: Record<SaveStatusValue, string> = {
  saved: '저장됨',
  saving: '저장 중…',
  offline: '오프라인 — 재시도 중',
  error: '저장 실패',
  conflict: '충돌',
};
export const LOADING_LABEL = '불러오는 중…';
export const CONFLICT_MESSAGE = '다른 곳에서 바뀌었습니다';

export const SAVE_ERROR_MESSAGE = '서버가 저장을 거절했습니다. 편집은 보관되어 있습니다.';

const inConflict = (state: PersistenceState) =>
  state.phase === 'ready' && state.status === 'conflict';
const inSaveError = (state: PersistenceState) =>
  state.phase === 'ready' && state.status === 'error';

/** The top bar's save indicator, plus the way out of a conflict or a save error. */
export function SaveStatus({
  state,
  onReload,
  onRetry,
}: {
  state: PersistenceState;
  onReload: () => void;
  onRetry: () => void;
}) {
  const label = state.phase === 'loading' ? LOADING_LABEL : SAVE_STATUS_LABELS[state.status];
  const tone = state.phase === 'loading' ? 'saving' : state.status;
  return (
    <>
      {inConflict(state) && (
        <button type="button" className={styles.reload} title={CONFLICT_MESSAGE} onClick={onReload}>
          다시 불러오기
        </button>
      )}
      {inSaveError(state) && (
        <button
          type="button"
          className={styles.reload}
          title={SAVE_ERROR_MESSAGE}
          onClick={onRetry}
        >
          다시 시도
        </button>
      )}
      <p className={styles.status} data-tone={tone} data-testid="save-status" aria-live="polite">
        {label}
      </p>
    </>
  );
}

/**
 * One-line messages that go with the status. They sit by the title, where a
 * narrow window can cut them short (the full text is in the tooltip).
 */
export function SaveMessages({ state }: { state: PersistenceState }) {
  return (
    <>
      {inConflict(state) && (
        <p className={styles.message} data-tone="conflict" title={CONFLICT_MESSAGE}>
          {CONFLICT_MESSAGE}
        </p>
      )}
      {state.notice !== null && (
        <p className={styles.message} data-testid="save-notice" title={state.notice}>
          {state.notice}
        </p>
      )}
    </>
  );
}
