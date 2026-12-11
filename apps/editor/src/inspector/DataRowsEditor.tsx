// "값 직접 입력" for an unbound data prop whose spec has fields (Table columns):
// one row of inputs per item, rows added, moved and removed here. Every change
// that leaves the rows valid becomes one setProps with the whole array.
import { SAMPLE_MAX_ROWS } from '@linkly/ir';
import { useState, type KeyboardEvent } from 'react';
import { useEditingAllowed } from '../shell/editingAllowed';
import styles from './Inspector.module.css';

export type FieldType = 'string' | 'number' | 'boolean';
export type DataRow = Record<string, string | number | boolean>;

export const KEY_ERROR = '열 키가 비었거나 겹칩니다';

const EMPTY: Record<FieldType, string | number | boolean> = {
  string: '',
  number: 0,
  boolean: false,
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The document's value as rows of exactly `fields`; a missing or mistyped value is that type's empty value. */
export function toRows(value: unknown, fields: Readonly<Record<string, FieldType>>): DataRow[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).map((item) =>
    Object.fromEntries(
      Object.entries(fields).map(([name, type]) => {
        const cell = Object.hasOwn(item, name) ? item[name] : undefined;
        return [name, typeof cell === type ? (cell as string | number | boolean) : EMPTY[type]];
      }),
    ),
  );
}

/** Whether some row's `key` is blank or the same as another row's. */
export function hasKeyProblem(rows: readonly DataRow[]): boolean {
  const keys = rows.map((row) => String(row['key'] ?? '').trim());
  return keys.some((key) => key === '') || new Set(keys).size !== keys.length;
}

/** A text cell: confirmed on Enter or leaving it, Escape puts the row's value back. */
function CellInput({
  label,
  value,
  numeric,
  disabled,
  onCommit,
}: {
  label: string;
  value: string;
  numeric: boolean;
  disabled: boolean;
  onCommit: (text: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    if (draft !== value) onCommit(draft);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setDraft(null);
    }
  };
  return (
    <input
      type="text"
      inputMode={numeric ? 'decimal' : undefined}
      className={styles.input}
      aria-label={label}
      value={draft ?? value}
      disabled={disabled}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={onKeyDown}
    />
  );
}

/**
 * The rows editor. `needsKeys`: another prop takes its fields from these rows'
 * `key`s (Table rows → columns), so a blank or repeated key is not sent and
 * KEY_ERROR shows instead, the typed rows kept.
 */
export function DataRowsEditor({
  label,
  fields,
  value,
  needsKeys,
  onSet,
}: {
  label: string;
  fields: Readonly<Record<string, FieldType>>;
  value: unknown;
  needsKeys: boolean;
  onSet: (rows: DataRow[]) => void;
}) {
  const disabled = !useEditingAllowed();
  const [rows, setRows] = useState(() => toRows(value, fields));
  const [error, setError] = useState<string | null>(null);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    // The document changed (this editor's own setProps, undo, another panel): show it.
    setSeen(value);
    setRows(toRows(value, fields));
    setError(null);
  }
  const names = Object.keys(fields);

  const change = (next: DataRow[]) => {
    setRows(next);
    if (needsKeys && hasKeyProblem(next)) {
      setError(KEY_ERROR);
      return;
    }
    setError(null);
    onSet(next);
  };
  const setCell = (index: number, name: string, cell: string | number | boolean) =>
    change(rows.map((row, i) => (i === index ? { ...row, [name]: cell } : row)));
  const move = (index: number, to: number) => {
    const next = [...rows];
    const [row] = next.splice(index, 1);
    next.splice(to, 0, row as DataRow);
    change(next);
  };
  const add = () =>
    change([...rows, Object.fromEntries(names.map((name) => [name, EMPTY[fields[name]!]]))]);

  return (
    <div className={styles.rowsEditor} data-testid="rows-editor">
      {rows.length === 0 && <p className={styles.hint}>행이 없습니다</p>}
      {rows.map((row, index) => (
        <div
          // Rows have no id of their own; an input's unconfirmed text is confirmed on blur first.
          key={index}
          role="group"
          aria-label={`${label} ${index + 1}행`}
          className={styles.dataRow}
          data-testid="rows-editor-row"
        >
          {names.map((name) => {
            const type = fields[name]!;
            const cellLabel = `${label} ${index + 1}행 ${name}`;
            if (type === 'boolean') {
              return (
                <label key={name} className={styles.dataCell}>
                  <input
                    type="checkbox"
                    className={styles.checkbox}
                    aria-label={cellLabel}
                    checked={row[name] === true}
                    disabled={disabled}
                    onChange={(event) => setCell(index, name, event.target.checked)}
                  />
                  <span>{name}</span>
                </label>
              );
            }
            return (
              <label key={name} className={styles.dataCell}>
                <span>{name}</span>
                <CellInput
                  label={cellLabel}
                  value={String(row[name])}
                  numeric={type === 'number'}
                  disabled={disabled}
                  onCommit={(text) => {
                    if (type === 'string') setCell(index, name, text);
                    else if (text.trim() !== '' && Number.isFinite(Number(text))) {
                      setCell(index, name, Number(text));
                    }
                  }}
                />
              </label>
            );
          })}
          <div className={styles.dataRowActions}>
            <button
              type="button"
              className={styles.smallButton}
              aria-label={`${label} ${index + 1}행 위로`}
              disabled={disabled || index === 0}
              onClick={() => move(index, index - 1)}
            >
              ↑
            </button>
            <button
              type="button"
              className={styles.smallButton}
              aria-label={`${label} ${index + 1}행 아래로`}
              disabled={disabled || index === rows.length - 1}
              onClick={() => move(index, index + 1)}
            >
              ↓
            </button>
            <button
              type="button"
              className={styles.smallButton}
              aria-label={`${label} ${index + 1}행 삭제`}
              disabled={disabled}
              onClick={() => change(rows.filter((_, i) => i !== index))}
            >
              삭제
            </button>
          </div>
        </div>
      ))}
      <div className={styles.actionRow}>
        <button
          type="button"
          className={styles.smallButton}
          disabled={disabled || rows.length >= SAMPLE_MAX_ROWS}
          onClick={add}
        >
          {/* With needsKeys each item is a column of the other prop (Table columns). */}
          {needsKeys ? '열 추가' : '항목 추가'}
        </button>
        {rows.length >= SAMPLE_MAX_ROWS && (
          <span className={styles.hint}>최대 {SAMPLE_MAX_ROWS}행입니다</span>
        )}
      </div>
      {error !== null && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}
