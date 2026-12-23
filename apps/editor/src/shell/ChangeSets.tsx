// The 변경 묶음 section of the 기록 tab: the project's change sets from the
// server, newest first under their dates, and a button that closes the open
// one. Pressing a set shows its detail in place of the list.
import type { ChangeSet } from '@linkly/ir';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { historyCodegenClient, type CodegenClient } from '../codeview/codegenClient';
import { ChangeSetRequestError, usePersistenceState, type Persistence } from '../persistence';
import { useEditorStore } from '../store';
import { ChangeSetDetail } from './ChangeSetDetail';
import { IMPACT_LABELS } from './changeSetHistory';
import styles from './ChangeSets.module.css';
import { dayText, sameDay, timeText } from './changeSetTime';
import { VIEWING_BLOCKED } from './editingAllowed';

/** Quiet time after a save before the list is read again. */
export const CHANGE_SETS_RELOAD_MS = 1000;
/** Shown when 묶음 닫기 found edits it could not save; nothing is closed then. */
export const SAVE_NOT_DONE = '저장이 끝나지 않아 묶음을 닫지 못했습니다';

/** "노드 3 · 토큰 1": only the kinds the set touched. */
export function impactText(impact: ChangeSet['impact']): string {
  return IMPACT_LABELS.filter(([key]) => impact[key].length > 0)
    .map(([key, label]) => `${label} ${impact[key].length}`)
    .join(' · ');
}

const reasonOf = (error: unknown): string =>
  error instanceof ChangeSetRequestError ? error.reason : '알 수 없는 오류';

interface Loaded {
  /** null until the first answer. */
  sets: ChangeSet[] | null;
  /** Why the last read failed; null after a good one. */
  error: string | null;
}

export function ChangeSets({
  persistence,
  visible,
  codegenClient = historyCodegenClient,
}: {
  persistence: Persistence;
  /** Read when it becomes true, and after each save while it stays true. */
  visible: boolean;
  /** Generates the code a set's detail compares. */
  codegenClient?: CodegenClient;
}) {
  const serverVersion = usePersistenceState(persistence)?.serverVersion ?? 0;
  const viewing = useEditorStore((state) => state.viewing !== null);
  const [loaded, setLoaded] = useState<Loaded>({ sets: null, error: null });
  /** saving: waiting for unsaved edits to reach the server; closing: the close request is out. */
  const [closing, setClosing] = useState<'saving' | 'closing' | null>(null);
  const [closeError, setCloseError] = useState<string | null>(null);
  /** The set whose detail is shown in place of the list. */
  const [openSet, setOpenSet] = useState<ChangeSet | null>(null);
  /** What the last revert left to say. */
  const [revertNote, setRevertNote] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  /** The set whose row takes focus when the list comes back. */
  const returnTo = useRef<string | null>(null);
  /** Only the newest read may update the list. */
  const latestRead = useRef(0);
  const opened = useRef(false);
  const seenVersion = useRef(serverVersion);

  const load = useCallback(async () => {
    const read = ++latestRead.current;
    try {
      const sets = await persistence.listChangeSets();
      if (read === latestRead.current) setLoaded({ sets, error: null });
    } catch (error) {
      if (read === latestRead.current) {
        setLoaded((before) => ({ sets: before.sets, error: reasonOf(error) }));
      }
    }
  }, [persistence]);

  useEffect(() => {
    if (!visible) {
      opened.current = false;
      return;
    }
    if (!opened.current) {
      opened.current = true;
      seenVersion.current = serverVersion;
      void load();
      return;
    }
    if (serverVersion === seenVersion.current) return;
    const timer = setTimeout(() => {
      seenVersion.current = serverVersion;
      void load();
    }, CHANGE_SETS_RELOAD_MS);
    return () => clearTimeout(timer);
  }, [visible, serverVersion, load]);

  useEffect(() => {
    if (openSet !== null || returnTo.current === null) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-set="${returnTo.current}"] > button`)
      ?.focus();
    returnTo.current = null;
  }, [openSet]);

  if (openSet !== null) {
    const back = () => {
      returnTo.current = openSet.id;
      setOpenSet(null);
    };
    return (
      <ChangeSetDetail
        persistence={persistence}
        listed={openSet}
        visible={visible}
        codegenClient={codegenClient}
        onBack={back}
        onReverted={(note) => {
          setRevertNote(note);
          back();
          void load();
        }}
      />
    );
  }

  const newest = loaded.sets?.[0];
  const canClose = !viewing && newest !== undefined && !newest.closed && closing === null;

  // Edits not yet on the server are saved first, so the set closed is the one the user saw grow.
  const close = async () => {
    if (!canClose) return;
    setClosing('saving');
    if (!(await persistence.flush())) {
      setCloseError(SAVE_NOT_DONE);
      setClosing(null);
      return;
    }
    setClosing('closing');
    try {
      await persistence.closeChangeSet();
      setCloseError(null);
    } catch (error) {
      setCloseError(`묶음을 닫지 못했습니다(${reasonOf(error)})`);
    } finally {
      setClosing(null);
    }
    await load();
  };

  return (
    <section className={styles.section} aria-labelledby="changesets-title" data-testid="changesets">
      <div className={styles.head}>
        <h2 id="changesets-title" className={styles.title}>
          변경 묶음
        </h2>
        <button
          type="button"
          className={styles.button}
          aria-disabled={!canClose}
          aria-describedby={viewing ? 'changesets-blocked' : undefined}
          title={canClose ? '진행 중인 묶음을 닫고 다음 편집부터 새 묶음을 시작합니다' : undefined}
          onClick={() => void close()}
        >
          {closing === 'saving' ? '저장 중…' : '묶음 닫기'}
        </button>
      </div>
      {viewing && (
        <p id="changesets-blocked" className={styles.note} data-testid="changesets-blocked">
          {VIEWING_BLOCKED}
        </p>
      )}
      {closeError !== null && (
        <p role="alert" className={styles.alert} data-testid="changesets-close-error">
          {closeError}
        </p>
      )}
      {revertNote !== null && (
        <p role="status" className={styles.note} data-testid="revert-note">
          {revertNote}
        </p>
      )}
      {loaded.error !== null ? (
        <div role="alert" className={styles.alert} data-testid="changesets-error">
          <p className={styles.alertText}>변경 묶음을 불러오지 못했습니다({loaded.error})</p>
          <button type="button" className={styles.button} onClick={() => void load()}>
            다시 시도
          </button>
        </div>
      ) : loaded.sets === null ? (
        <p className={styles.note} data-testid="changesets-loading">
          불러오는 중…
        </p>
      ) : loaded.sets.length === 0 ? (
        <p className={styles.note} data-testid="changesets-empty">
          아직 변경 묶음이 없습니다
        </p>
      ) : (
        <ol ref={listRef} className={styles.list} aria-label="변경 묶음 목록">
          {loaded.sets.map((set, index, sets) => {
            const impact = impactText(set.impact);
            const newer = sets[index - 1];
            return (
              <Fragment key={set.id}>
                {(newer === undefined || !sameDay(newer.startedAt, set.startedAt)) && (
                  <li className={styles.day} data-testid="changeset-day">
                    <h3 className={styles.dayTitle}>{dayText(set.startedAt)}</h3>
                  </li>
                )}
                <li
                  data-testid="changeset-row"
                  data-set={set.id}
                  data-kind={set.kind}
                  data-closed={set.closed}
                >
                  <button
                    type="button"
                    className={styles.row}
                    onClick={() => {
                      setRevertNote(null);
                      setOpenSet(set);
                    }}
                  >
                    <span className={styles.rowHead}>
                      <span className={styles.name} title={set.name}>
                        {set.name}
                      </span>
                      {set.kind === 'structural' && <span className={styles.badge}>구조</span>}
                      {!set.closed && <span className={styles.badgeOpen}>진행 중</span>}
                    </span>
                    <span className={styles.meta}>
                      {timeText(set.startedAt)} · op {set.opCount}개
                      {impact === '' ? '' : ` · ${impact}`}
                    </span>
                  </button>
                </li>
              </Fragment>
            );
          })}
        </ol>
      )}
    </section>
  );
}
