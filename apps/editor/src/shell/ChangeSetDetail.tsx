// One change set in the 기록 tab, in place of the list: what it touched, what
// it did to the generated code, and 이 묶음 되돌리기.
import type { ChangeSet, NodeId } from '@linkly/ir';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CodegenClient } from '../codeview/codegenClient';
import { ProjectDiff } from '../codeview/ProjectDiff';
import { usePersistenceState, type Persistence } from '../persistence';
import { editedDoc, useEditorStore, useEditorStoreApi } from '../store';
import listStyles from './ChangeSets.module.css';
import styles from './ChangeSetDetail.module.css';
import {
  failureReason,
  impactTargets,
  loadChangeSet,
  revertChangeSet,
  tryRevert,
  type LoadedChangeSet,
  type RevertResult,
} from './changeSetHistory';
import { dayText, sameDay, timeText } from './changeSetTime';
import { useEditingAllowed, VIEWING_BLOCKED } from './editingAllowed';
import { ImpactList } from './ImpactList';
import { RevertDialog } from './RevertDialog';

/** Quiet time after a save before the set is read again. */
export const DETAIL_RELOAD_MS = 1000;

const periodText = ({ startedAt, endedAt }: ChangeSet): string => {
  const end = sameDay(startedAt, endedAt) ? '' : `${dayText(endedAt)} `;
  return `${dayText(startedAt)} ${timeText(startedAt)} ~ ${end}${timeText(endedAt)}`;
};

export function ChangeSetDetail({
  persistence,
  listed,
  visible,
  codegenClient,
  onBack,
  onReverted,
}: {
  persistence: Persistence;
  /** The set as the list had it; shown until it is read again here. */
  listed: ChangeSet;
  /** Read when it becomes true, and after each save while it stays true. */
  visible: boolean;
  codegenClient: CodegenClient;
  onBack: () => void;
  /** The set was undone; `note` says what else the user should know. */
  onReverted: (note: string | null) => void;
}) {
  const editor = useEditorStoreApi();
  const doc = useEditorStore(editedDoc);
  const viewing = useEditorStore((state) => state.viewing !== null);
  const editingAllowed = useEditingAllowed() && !viewing;
  const serverVersion = usePersistenceState(persistence)?.serverVersion ?? 0;
  const [loaded, setLoaded] = useState<LoadedChangeSet | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  /** What the open dialog asks about, read after 이 묶음 되돌리기 was pressed. */
  const [asking, setAsking] = useState<{
    loaded: LoadedChangeSet;
    alsoRemoved: readonly NodeId[];
  } | null>(null);
  const [revertError, setRevertError] = useState<string | null>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  /** Only the newest read may update the screen. */
  const latestRead = useRef(0);
  /** The server version the screen was read at; null before the first read. */
  const readVersion = useRef<number | null>(null);
  const { firstSeq } = listed;

  const load = useCallback(async () => {
    const read = ++latestRead.current;
    readVersion.current = persistence.getState().serverVersion;
    const found = await loadChangeSet(persistence, editor, firstSeq);
    if (read !== latestRead.current) return;
    if (found.ok) {
      // Later than when the read began if it had to save first.
      readVersion.current = found.loaded.version;
      setLoaded(found.loaded);
    }
    setLoadError(found.ok ? null : found.reason);
  }, [persistence, editor, firstSeq]);

  useEffect(() => {
    if (!visible) return;
    if (readVersion.current === null) {
      void load();
      return;
    }
    if (serverVersion === readVersion.current) return;
    const timer = setTimeout(() => {
      if (persistence.getState().serverVersion !== readVersion.current) void load();
    }, DETAIL_RELOAD_MS);
    return () => clearTimeout(timer);
  }, [visible, serverVersion, load, persistence]);

  useEffect(() => {
    backRef.current?.focus();
  }, []);

  const set = loaded?.set ?? listed;
  const past = loaded === null ? [] : [loaded.after, loaded.before];
  const canRevert = editingAllowed && loaded !== null && loadError === null && !checking;

  // Read again: the conflicts asked about must be those of the document as it is now.
  const ask = async () => {
    if (!canRevert) return;
    setChecking(true);
    setRevertError(null);
    const found = await loadChangeSet(persistence, editor, firstSeq);
    setChecking(false);
    if (!found.ok) {
      setRevertError(found.reason);
      return;
    }
    // A version was opened while this was read: the note under the button says why nothing opens.
    if (editor.getState().viewing !== null) return;
    const tried = tryRevert(editor.getState().doc, found.loaded);
    if (tried.ok) setAsking({ loaded: found.loaded, alsoRemoved: tried.alsoRemoved });
    else setRevertError(tried.reason);
  };

  const closeDialog = (result: RevertResult | null) => {
    setAsking(null);
    if (result === null) return;
    if (result.ok) onReverted(result.note);
    else setRevertError(result.reason);
  };

  return (
    <section
      className={styles.detail}
      aria-labelledby="changeset-detail-title"
      data-testid="changeset-detail"
    >
      <button
        ref={backRef}
        type="button"
        className={`${listStyles.button} ${styles.back}`}
        onClick={onBack}
      >
        ← 목록
      </button>
      <div className={styles.block}>
        <h2 id="changeset-detail-title" className={styles.name}>
          {set.name}
        </h2>
        <p className={styles.meta}>{periodText(set)}</p>
        <p className={styles.meta}>
          {set.kind === 'structural' ? '구조' : '편집'} · op {set.opCount}개
        </p>
      </div>
      <div className={styles.block}>
        <h3 className={styles.subtitle}>영향</h3>
        <ImpactList targets={impactTargets(set.impact, doc, past)} />
      </div>
      <div className={styles.block}>
        <h3 className={styles.subtitle}>코드 변경</h3>
        {loadError !== null ? (
          <div role="alert" className={styles.failure} data-testid="changeset-detail-error">
            <p>묶음을 불러오지 못했습니다: {loadError}</p>
            <button type="button" className={listStyles.button} onClick={() => void load()}>
              다시 시도
            </button>
          </div>
        ) : loaded === null ? (
          <p className={styles.note} data-testid="changeset-detail-loading">
            불러오는 중…
          </p>
        ) : (
          <ProjectDiff client={codegenClient} before={loaded.before} after={loaded.after} />
        )}
      </div>
      {revertError !== null && (
        <p role="alert" className={styles.failure} data-testid="revert-error">
          되돌릴 수 없습니다: {revertError}
        </p>
      )}
      <button
        type="button"
        className={listStyles.button}
        aria-disabled={!canRevert}
        aria-describedby={viewing ? 'revert-blocked' : undefined}
        onClick={() => void ask()}
      >
        {checking ? '확인하는 중…' : '이 묶음 되돌리기'}
      </button>
      {viewing && (
        <p id="revert-blocked" className={styles.note} data-testid="revert-blocked">
          {VIEWING_BLOCKED}
        </p>
      )}
      {asking !== null && (
        <RevertDialog
          loaded={asking.loaded}
          alsoRemoved={asking.alsoRemoved}
          doc={doc}
          apply={() =>
            revertChangeSet(persistence, editor, asking.loaded).catch((error: unknown) => ({
              ok: false,
              reason: failureReason(error),
            }))
          }
          onClose={closeDialog}
        />
      )}
    </section>
  );
}
