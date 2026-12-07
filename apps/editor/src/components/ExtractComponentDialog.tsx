// The 컴포넌트로 만들기 dialog: a name, the values instances may change, and
// 만들기. It opens through extractDialogStore (⌘⌥K or the property panel's
// button) and sends the plan as one dispatch, so one ⌘Z undoes it.
import type { NodeId } from '@linkly/ir';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { useStore } from 'zustand';
import { canvasStore } from '../canvas/canvasStore';
import { selectionStore } from '../selection/selectionStore';
import { useEditingAllowed } from '../shell/editingAllowed';
import { useEditorStoreApi } from '../store';
import {
  extractComponent,
  extractDialogStore,
  type ExtractDialogStore,
  type ExtractRequest,
} from './componentActions';
import {
  collectExposeCandidates,
  componentNameError,
  defaultComponentName,
  errorText,
  propNameError,
  type ErrorText,
} from './componentModel';
import styles from './ExtractComponentDialog.module.css';

/** Renders the dialog while `store` has a request. */
export function ExtractComponentDialog({
  store = extractDialogStore,
}: {
  store?: ExtractDialogStore;
}) {
  const request = useStore(store, (state) => state.request);
  const editingAllowed = useEditingAllowed();
  // A project (re)loading under the dialog: its ids belong to a document that is going away.
  useEffect(() => {
    if (!editingAllowed) store.getState().close();
  }, [editingAllowed, store, request]);
  // The store outlives the editor: a request left open would come back on the
  // next mount, and while it is open the keymap ignores every key.
  useEffect(() => () => store.getState().close(), [store]);
  if (request === null) return null;
  // A fresh form per opening.
  return <DialogBody key={request.id} request={request} onClose={() => store.getState().close()} />;
}

/** Clicks that do their own thing with focus; any other click in the dialog keeps focus where it is. */
const FOCUS_TAKING = 'input, textarea, button, label, select';

const FOCUSABLE = 'input:not(:disabled), button:not(:disabled), [tabindex="0"]';

function DialogBody({ request, onClose }: { request: ExtractRequest; onClose: () => void }) {
  const editor = useEditorStoreApi();
  const editingAllowed = useEditingAllowed();
  const titleId = useId();
  const nameId = useId();
  const nameErrorId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  // Read once: the dialog is modal, so the document and the palette do not change under it.
  const [doc] = useState(() => editor.getState().doc);
  const [palette] = useState(() => canvasStore.getState().palette);
  const candidates = useMemo(
    () => collectExposeCandidates(doc, request.ids, palette),
    [doc, request.ids, palette],
  );
  const [name, setName] = useState(() => defaultComponentName(doc, request.ids));
  const [checked, setChecked] = useState<ReadonlySet<number>>(new Set());
  const [propNames, setPropNames] = useState(() => candidates.map((c) => c.defaultName));
  const [failure, setFailure] = useState<ErrorText | null>(null);

  useEffect(() => {
    nameRef.current?.focus();
    nameRef.current?.select();
  }, []);

  const nameError = componentNameError(doc, name);
  const chosen = candidates.flatMap((candidate, index) =>
    checked.has(index) ? [{ index, candidate, name: propNames[index] ?? '' }] : [],
  );
  const propErrors = new Map<number, string>();
  for (const entry of chosen) {
    const others = chosen.filter((other) => other.index !== entry.index).map((o) => o.name);
    const error = propNameError(entry.name, others);
    if (error !== null) propErrors.set(entry.index, error);
  }
  const canCreate = editingAllowed && nameError === null && propErrors.size === 0;
  // Set before closing moves focus out on purpose, so onBlur does not pull it back.
  const closing = useRef(false);

  const cancel = () => {
    closing.current = true;
    onClose();
    const back = request.returnFocus;
    if (back?.isConnected) back.focus();
  };

  const create = () => {
    if (!canCreate) return;
    const result = extractComponent(editor, selectionStore, {
      ids: request.ids as NodeId[],
      name,
      expose: chosen.map(({ candidate, name: propName }) => ({
        node: candidate.node,
        field: candidate.field,
        name: propName,
      })),
    });
    if (!result.ok) {
      setFailure(errorText(result.error, '컴포넌트를 만들지 못했습니다'));
      return;
    }
    closing.current = true;
    onClose();
    // The canvas takes no focus itself: the page does, so the canvas keys (⌘Z, Delete) apply.
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // The editor's keymap listens on window: keys pressed in the dialog stay in the dialog.
    event.stopPropagation();
    // Escape during 한글 composition ends the composition, not the dialog.
    // keyCode 229: Safari reports composition this way without isComposing.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
    } else if (event.key === 'Tab') {
      // aria-modal: Tab cycles inside the dialog.
      const items = [...(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      const first = items[0];
      const last = items.at(-1);
      if (first === undefined || last === undefined) return;
      if (document.activeElement === dialogRef.current) {
        // Focus on the box itself (after a click on the title): into the controls, not out.
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  // A click on the title, the padding or the backdrop would move focus to the
  // page, where the editor's keys act on the canvas behind the dialog.
  const onMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element) || event.target.closest(FOCUS_TAKING) === null) {
      event.preventDefault();
    }
  };

  // Focus leaving the dialog any other way (a focused button disabled, a blur) comes back to it.
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (closing.current) return;
    const next = event.relatedTarget;
    if (next instanceof Node && dialogRef.current?.contains(next)) return;
    dialogRef.current?.focus();
  };

  return (
    <div
      className={styles.backdrop}
      data-testid="extract-dialog-backdrop"
      onMouseDown={onMouseDown}
    >
      <div
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid="extract-dialog"
        onKeyDown={onKeyDown}
        onBlur={onBlur}
      >
        <form
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            create();
          }}
        >
          <h2 id={titleId} className={styles.title}>
            컴포넌트로 만들기
          </h2>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={nameId}>
              이름
            </label>
            <input
              ref={nameRef}
              id={nameId}
              className={styles.input}
              value={name}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={nameError !== null || undefined}
              aria-describedby={nameError !== null ? nameErrorId : undefined}
              onChange={(event) => {
                setName(event.target.value);
                setFailure(null);
              }}
            />
            {nameError !== null && (
              <p id={nameErrorId} className={styles.error}>
                {nameError}
              </p>
            )}
          </div>
          <fieldset className={styles.fieldset}>
            <legend className={styles.label}>밖에서 바꿀 수 있는 값</legend>
            {candidates.length === 0 ? (
              <p className={styles.hint} data-testid="extract-no-candidates">
                바꿀 수 있는 값이 없습니다
              </p>
            ) : (
              <ul className={styles.list}>
                {candidates.map((candidate, index) => (
                  <CandidateRow
                    key={`${candidate.node}:${candidate.field}`}
                    label={candidate.label}
                    preview={candidate.preview}
                    checked={checked.has(index)}
                    propName={propNames[index] ?? ''}
                    error={propErrors.get(index) ?? null}
                    onCheck={(on) => {
                      const next = new Set(checked);
                      if (on) next.add(index);
                      else next.delete(index);
                      setChecked(next);
                      setFailure(null);
                    }}
                    onRename={(value) => {
                      setPropNames(propNames.map((old, i) => (i === index ? value : old)));
                      setFailure(null);
                    }}
                  />
                ))}
              </ul>
            )}
          </fieldset>
          {failure !== null && (
            <div className={styles.alert} role="alert" data-testid="extract-error">
              <p>{failure.message}</p>
              {failure.detail !== undefined && <p className={styles.detail}>{failure.detail}</p>}
            </div>
          )}
          <div className={styles.actions}>
            <button type="button" className={styles.button} onClick={cancel}>
              취소
            </button>
            <button type="submit" className={styles.primary} disabled={!canCreate}>
              만들기
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function CandidateRow({
  label,
  preview,
  checked,
  propName,
  error,
  onCheck,
  onRename,
}: {
  label: string;
  preview: string;
  checked: boolean;
  propName: string;
  error: string | null;
  onCheck: (checked: boolean) => void;
  onRename: (value: string) => void;
}) {
  const checkId = useId();
  const errorId = useId();
  return (
    <li className={styles.row} data-testid="extract-candidate">
      <input
        id={checkId}
        type="checkbox"
        className={styles.checkbox}
        checked={checked}
        onChange={(event) => onCheck(event.target.checked)}
      />
      <div className={styles.rowText}>
        <label className={styles.rowLabel} htmlFor={checkId}>
          {label}
        </label>
        {preview !== '' && <span className={styles.preview}>{preview}</span>}
      </div>
      <input
        className={styles.input}
        value={propName}
        disabled={!checked}
        autoComplete="off"
        spellCheck={false}
        aria-label={`${label} 속성 이름`}
        aria-invalid={error !== null || undefined}
        aria-describedby={error !== null ? errorId : undefined}
        onChange={(event) => onRename(event.target.value)}
      />
      {error !== null && (
        <p id={errorId} className={styles.error}>
          {error}
        </p>
      )}
    </li>
  );
}
