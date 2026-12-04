import { useState, type KeyboardEvent } from 'react';
import { useEditingAllowed } from '../shell/editingAllowed';
import type { Parsed } from './parse';
import styles from './Inspector.module.css';

interface CommitInputProps<T> {
  id: string;
  /** What the document holds now, as text. */
  value: string;
  parse: (text: string) => Parsed<T>;
  /** Called once per confirmed change that parses; the caller skips equal values. */
  onCommit: (value: T) => void;
  multiline?: boolean;
}

/**
 * A text field that edits the document only when the user confirms: Enter or
 * leaving the field (⌘/Ctrl+Enter in a multiline field). Escape puts the
 * document's value back. A value that does not parse stays in the field with
 * its message and makes no op.
 */
export function CommitInput<T>({
  id,
  value,
  parse,
  onCommit,
  multiline = false,
}: CommitInputProps<T>) {
  const disabled = !useEditingAllowed();
  /** What the user typed and has not confirmed; null shows `value`. */
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [seenValue, setSeenValue] = useState(value);
  if (seenValue !== value) {
    // The document changed elsewhere (undo, another panel): show it unless the user is typing here.
    setSeenValue(value);
    if (!focused) {
      setDraft(null);
      setError(null);
    }
  }

  const commit = () => {
    if (draft === null) return;
    if (draft === value) {
      setDraft(null);
      setError(null);
      return;
    }
    const parsed = parse(draft);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setDraft(null);
    setError(null);
    onCommit(parsed.value);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      // Only the field reverts: canvas shortcuts (e.g. Escape clearing the selection) do not fire.
      event.preventDefault();
      event.stopPropagation();
      setDraft(null);
      setError(null);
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
