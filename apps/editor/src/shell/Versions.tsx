// The 버전 section at the top of the 기록 tab: naming the document as it is now,
// and the versions newest first, each with 보기 (read-only, see versionView.ts).
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { DuplicateVersionNameError, type Persistence, type Version } from '../persistence';
import { useEditorStore, useEditorStoreApi } from '../store';
import listStyles from './ChangeSets.module.css';
import { failureReason } from './changeSetHistory';
import { dayText, timeText } from './changeSetTime';
import { VIEWING_BLOCKED } from './editingAllowed';
import styles from './Versions.module.css';
import { cancelOpening, openVersion } from './versionView';

export const VERSION_NOT_MADE_UNSAVED = '저장이 끝나지 않아 버전을 만들지 못했습니다';
/** The server's limit, after trimming. */
export const VERSION_NAME_MAX = 60;
export const VERSION_NAME_LENGTH = `1~${VERSION_NAME_MAX}자로 입력하세요`;
/** For a NUL character, which the server refuses too. */
export const VERSION_NAME_CHARACTERS = '쓸 수 없는 문자가 있습니다';

export function Versions({
  persistence,
  visible,
}: {
  persistence: Persistence;
  /** The list is read each time it becomes true. */
  visible: boolean;
}) {
  const editor = useEditorStoreApi();
  const viewingId = useEditorStore((state) => state.viewing?.version.id ?? null);
  const [{ versions, error: listError }, setLoaded] = useState<{
    versions: Version[] | null;
    error: string | null;
  }>({ versions: null, error: null });
  /** The name being typed; null: the form is closed. */
  const [draft, setDraft] = useState<string | null>(null);
  /** What is wrong with the name, next to the input. */
  const [nameError, setNameError] = useState<string | null>(null);
  /** Why the last 저장 or 보기 did not go through. */
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** The version 보기 is reading, and the one shown when it was pressed. */
  const [opening, setOpening] = useState<{ id: string; from: string | null } | null>(null);
  const nameId = useId();
  const nameErrorId = useId();
  const makeRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  /** Only the newest read may update the list. */
  const latestRead = useRef(0);
  const formOpen = draft !== null;
  const viewing = viewingId !== null;
  // 편집으로 돌아가기 meanwhile calls it off (closeVersion).
  const openingId = opening !== null && opening.from === viewingId ? opening.id : null;

  const load = useCallback(async () => {
    const read = ++latestRead.current;
    try {
      const versions = await persistence.listVersions();
      if (read === latestRead.current) setLoaded({ versions, error: null });
    } catch (error) {
      if (read === latestRead.current) {
        setLoaded((before) => ({ versions: before.versions, error: failureReason(error) }));
      }
    }
  }, [persistence]);

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  useEffect(() => () => cancelOpening(editor), [editor]);

  // The input takes focus when the form opens; its button gets it back when the form
  // closes with the focus in it (보기 closes it with the focus on the row).
  const wasOpen = useRef(false);
  useEffect(() => {
    if (formOpen) inputRef.current?.focus();
    else if (wasOpen.current && document.activeElement === document.body) makeRef.current?.focus();
    wasOpen.current = formOpen;
  }, [formOpen]);

  // 편집으로 돌아가기 goes away with its banner: focus returns to the version's 보기.
  const lastViewed = useRef<string | null>(null);
  useEffect(() => {
    if (viewingId === null && lastViewed.current !== null) {
      if (document.activeElement === document.body) {
        listRef.current
          ?.querySelector<HTMLElement>(`[data-version="${lastViewed.current}"] button`)
          ?.focus();
      }
    }
    lastViewed.current = viewingId;
  }, [viewingId]);

  const closeForm = () => {
    setDraft(null);
    setNameError(null);
    setFailure(null);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (draft === null || saving || openingId !== null) return;
    const name = draft.trim();
    if (name.length === 0 || name.length > VERSION_NAME_MAX) {
      setNameError(VERSION_NAME_LENGTH);
      return;
    }
    if (name.includes('\0')) {
      setNameError(VERSION_NAME_CHARACTERS);
      return;
    }
    setNameError(null);
    setFailure(null);
    setSaving(true);
    try {
      // The server names the document it has: unsaved edits go first.
      if (!(await persistence.flush())) {
        setFailure(VERSION_NOT_MADE_UNSAVED);
        return;
      }
      await persistence.createVersion(name);
    } catch (error) {
      if (error instanceof DuplicateVersionNameError) setNameError(error.reason);
      else setFailure(`버전을 만들지 못했습니다(${failureReason(error)})`);
      return;
    } finally {
      setSaving(false);
    }
    setDraft(null);
    await load();
  };

  const view = async (version: Version) => {
    if (openingId !== null || saving || version.id === viewingId) return;
    setFailure(null);
    const mine = { id: version.id, from: viewingId };
    setOpening(mine);
    const opened = await openVersion(persistence, editor, version);
    setOpening((now) => (now === mine ? null : now));
    if (opened === 'superseded') return;
    // A version shown has no form: 저장 would name the edited document, not the one shown.
    if (opened.ok) closeForm();
    else setFailure(opened.reason);
  };

  return (
    <section className={listStyles.section} aria-labelledby="versions-title" data-testid="versions">
      <div className={listStyles.head}>
        <h2 id="versions-title" className={listStyles.title}>
          버전
        </h2>
        {!formOpen && (
          <button
            ref={makeRef}
            type="button"
            className={listStyles.button}
            aria-disabled={viewing}
            title={viewing ? VIEWING_BLOCKED : '지금 문서를 이름을 붙여 남깁니다'}
            onClick={() => {
              if (viewing) return;
              setFailure(null);
              setDraft('');
            }}
          >
            버전 만들기
          </button>
        )}
      </div>
      {formOpen && (
        <form
          className={styles.form}
          noValidate
          onSubmit={(event) => void save(event)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing || saving) return;
            event.stopPropagation();
            closeForm();
          }}
        >
          <label htmlFor={nameId} className={styles.label}>
            버전 이름
          </label>
          <input
            ref={inputRef}
            id={nameId}
            className={styles.input}
            type="text"
            value={draft}
            readOnly={saving}
            autoComplete="off"
            aria-invalid={nameError !== null}
            aria-describedby={nameError !== null ? nameErrorId : undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              setNameError(null);
            }}
          />
          {nameError !== null && (
            <p
              id={nameErrorId}
              role="alert"
              className={styles.error}
              data-testid="version-name-error"
            >
              {nameError}
            </p>
          )}
          <div className={styles.actions}>
            <button
              type="submit"
              className={listStyles.button}
              aria-disabled={saving || openingId !== null}
            >
              {saving ? '저장 중…' : '저장'}
            </button>
            <button
              type="button"
              className={listStyles.button}
              aria-disabled={saving}
              onClick={() => {
                if (!saving) closeForm();
              }}
            >
              취소
            </button>
          </div>
        </form>
      )}
      {failure !== null && (
        <p role="alert" className={listStyles.alert} data-testid="version-failure">
          {failure}
        </p>
      )}
      {listError !== null ? (
        <div role="alert" className={listStyles.alert} data-testid="versions-error">
          <p className={listStyles.alertText}>버전을 불러오지 못했습니다({listError})</p>
          <button type="button" className={listStyles.button} onClick={() => void load()}>
            다시 시도
          </button>
        </div>
      ) : versions === null ? (
        <p className={listStyles.note} data-testid="versions-loading">
          불러오는 중…
        </p>
      ) : versions.length === 0 ? (
        <p className={listStyles.note} data-testid="versions-empty">
          아직 버전이 없습니다
        </p>
      ) : (
        <ol ref={listRef} className={`${listStyles.list} ${styles.list}`} aria-label="버전 목록">
          {versions.map((version) => {
            const shown = version.id === viewingId;
            const text = shown ? '보는 중' : version.id === openingId ? '여는 중…' : '보기';
            return (
              <li
                key={version.id}
                className={styles.row}
                data-testid="version-row"
                data-version={version.id}
              >
                <div className={styles.about}>
                  <p className={listStyles.name} title={version.name}>
                    {version.name}
                  </p>
                  <p className={listStyles.meta}>
                    {dayText(version.createdAt)} {timeText(version.createdAt)} · #{version.seq}
                  </p>
                </div>
                <button
                  type="button"
                  className={listStyles.button}
                  aria-label={`${version.name} ${text}`}
                  aria-disabled={shown || openingId !== null || saving}
                  onClick={() => void view(version)}
                >
                  {text}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
