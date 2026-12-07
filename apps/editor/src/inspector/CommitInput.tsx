import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useEditingAllowed } from '../shell/editingAllowed';
import type { Parsed } from './parse';
import styles from './Inspector.module.css';

interface CommitInputProps<T> {
  id: string;
  /** What the document holds now, as text. */
  value: string;
  parse: (text: string) => Parsed<T>;
  /**
   * Called once per confirmed change that parses; the caller skips equal
   * values. Returning false (the document refused it) keeps the typed text in
   * the field instead of showing the document's value again.
   */
  onCommit: (value: T) => void | boolean;
  multiline?: boolean;
  /**
   * Where `onCommit` writes, beyond the node (e.g. the breakpoint). When it
   * changes under a value typed and not confirmed, that value goes to the old
   * target. The node needs no key here: the panel remounts per node, and
   * unmounting confirms the same way.
   */
  target?: string;
}

interface Committer<T> {
  value: string;
  parse: (text: string) => Parsed<T>;
  onCommit: (value: T) => void | boolean;
  /** Editing was blocked (project loading or reloading): nothing is sent. */
  disabled: boolean;
}

/** `send`'s answer when `onCommit` refused the value: the text stays, with no message of the field's own. */
const REFUSED = Symbol('refused');

/**
 * Sends `text` through `to`; returns the parse error, REFUSED when onCommit
 * returned false, or null when sent or equal to the shown value.
 */
function send<T>(to: Committer<T>, text: string): string | typeof REFUSED | null {
  if (to.disabled || text === to.value) return null;
  const parsed = to.parse(text);
  if (!parsed.ok) return parsed.error;
  return to.onCommit(parsed.value) === false ? REFUSED : null;
}

/**
 * A text field that edits the document only when the user confirms: Enter or
 * leaving the field (⌘/Ctrl+Enter in a multiline field). Escape puts the
 * document's value back. A value that does not parse stays in the field with
 * its message and makes no op. A value still in the field when its target
 * changes or the field goes away (selection moved) is confirmed to where it
 * was typed; one that does not parse is dropped.
 */
export function CommitInput<T>({
  id,
  value,
  parse,
  onCommit,
  multiline = false,
  target,
}: CommitInputProps<T>) {
  const disabled = !useEditingAllowed();
  /** What the user typed and has not confirmed; null shows `value`. */
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [seenValue, setSeenValue] = useState(value);
  const [seenDisabled, setSeenDisabled] = useState(disabled);
  if (seenDisabled !== disabled) {
    setSeenDisabled(disabled);
    if (disabled) {
      // The project is (re)loading: a value typed into the old document must not reach the new one.
      setDraft(null);
      setError(null);
    }
  }
  if (seenValue !== value) {
    // The document changed elsewhere (undo, another panel): show it unless the user is typing here.
    setSeenValue(value);
    if (!focused) {
      setDraft(null);
      setError(null);
    }
  }

  /** The last render's props and draft: where a pending draft belongs once those props moved on. */
  const last = useRef({ target, value, parse, onCommit, draft, disabled });
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { target, value, parse, onCommit, draft, disabled };
    if (before.target === target || before.draft === null) return;
    last.current.draft = null;
    send(before, before.draft);
    // Show the new target's value; a draft that did not parse is dropped with its message.
    setDraft(null);
    setError(null);
  }, [target, value, parse, onCommit, draft, disabled]);
  useLayoutEffect(
    () => () => {
      const pending = last.current.draft;
      // Cleared first, so a blur arriving after removal finds nothing to send again.
      last.current.draft = null;
      if (pending !== null) send(last.current, pending);
    },
    [],
  );

  /** Clears the pending draft now: a commit can unmount this field (a bound prop turns into a chip) before it renders again. */
  const discard = () => {
    last.current.draft = null;
    setDraft(null);
    setError(null);
  };

  const commit = () => {
    const pending = last.current.draft;
    if (pending === null) return;
    const failure = send({ value, parse, onCommit, disabled }, pending);
    if (failure === null) discard();
    // The caller says why it was refused; the typed text stays to be fixed or sent again.
    else if (failure === REFUSED) setError(null);
    else setError(failure);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      // Only the field reverts: canvas shortcuts (e.g. Escape clearing the selection) do not fire.
      event.preventDefault();
      event.stopPropagation();
      discard();
    } else if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      commit();
    }
  };

  const errorId = `${id}-error`;
  const shared = {
    id,
    value: draft ?? value,
    disabled,
    className: styles.input,
    'aria-invalid': error !== null ? true : undefined,
    'aria-describedby': error !== null ? errorId : undefined,
    onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
    onKeyDown,
    onFocus: () => setFocused(true),
    onBlur: () => {
      setFocused(false);
      commit();
    },
  };
  return (
    <>
      {multiline ? <textarea {...shared} rows={3} /> : <input {...shared} type="text" />}
      {error !== null && (
        <p id={errorId} className={styles.error}>
          {error}
        </p>
      )}
    </>
  );
}
