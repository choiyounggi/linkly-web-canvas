// The building blocks every section uses: the labelled field wrapper (with
// the 기본값으로 button), selects, checkboxes, value chips and the token picker.
import { bindRefOf, type CanvasDocument, type TokenValue } from '@linkly/ir';
import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useEditingAllowed } from '../shell/editingAllowed';
import { CommitInput } from './CommitInput';
import type { Parsed } from './parse';
import styles from './Inspector.module.css';

interface FieldProps {
  /** `data-field`, e.g. `props.label`, `style.width`. */
  field: string;
  label: string;
  /** The control the label names; omit for a field without one (slot). */
  htmlFor?: string;
  /** The value comes from the current breakpoint's layer. */
  overridden?: boolean;
  onReset?: () => void;
  /** Shown beside the label of an overridden field, e.g. 덮어씀. */
  overrideNote?: string;
  /** One line under the control, e.g. that another layer wins over this value. */
  note?: string;
  children: ReactNode;
}

export function Field({
  field,
  label,
  htmlFor,
  overridden = false,
  onReset,
  overrideNote,
  note,
  children,
}: FieldProps) {
  const disabled = !useEditingAllowed();
  return (
    <div
      className={styles.field}
      data-testid="inspector-field"
      data-field={field}
      data-overridden={overridden ? 'true' : undefined}
    >
      <div className={styles.fieldHead}>
        {htmlFor === undefined ? (
          <span className={styles.label}>{label}</span>
        ) : (
          <label className={styles.label} htmlFor={htmlFor}>
            {label}
          </label>
        )}
        {overridden && overrideNote !== undefined && (
          <span className={styles.overrideNote} data-testid="override-note">
            {overrideNote}
          </span>
        )}
        {overridden && onReset !== undefined && (
          <button
            type="button"
            className={styles.smallButton}
            disabled={disabled}
            aria-label={`${label} 기본값으로`}
            onClick={onReset}
          >
            기본값으로
          </button>
        )}
      </div>
      {children}
      {note !== undefined && (
        <p className={styles.hint} data-testid="field-note">
          {note}
        </p>
      )}
    </div>
  );
}

export interface Option {
  value: string;
  label: string;
}

interface SelectFieldProps {
  field: string;
  label: string;
  value: string;
  options: readonly Option[];
  onChange: (value: string) => void;
  overridden?: boolean;
  onReset?: () => void;
  overrideNote?: string;
  note?: string;
  /** Shown but not editable here (the reason goes in `note`). */
  locked?: boolean;
}

/** A select that edits on change. A value outside `options` shows as an empty choice. */
export function SelectField({
  field,
  label,
  value,
  options,
  onChange,
  locked = false,
  ...rest
}: SelectFieldProps) {
  const id = useId();
  const disabled = !useEditingAllowed() || locked;
  const known = options.some((option) => option.value === value);
  return (
    <Field field={field} label={label} htmlFor={id} {...rest}>
      <select
        id={id}
        className={styles.input}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {!known && <option value={value}>선택 안 함</option>}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function CheckboxField({
  field,
  label,
  checked,
  onChange,
  ...rest
}: {
  field: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  overridden?: boolean;
  onReset?: () => void;
  overrideNote?: string;
}) {
  const id = useId();
  const disabled = !useEditingAllowed();
  return (
    <Field field={field} label={label} htmlFor={id} {...rest}>
      <input
        id={id}
        type="checkbox"
        className={styles.checkbox}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </Field>
  );
}

/**
 * A value shown as a chip (a token or a data binding) with the button that
 * removes it; without `onAction` the chip is read-only and has no button.
 */
export function Chip({
  text,
  warning,
  action,
  actionLabel,
  onAction,
}: {
  text: string;
  warning?: string | undefined;
  action: string;
  actionLabel: string;
  onAction?: (() => void) | undefined;
}) {
  const disabled = !useEditingAllowed();
  return (
    <div className={styles.chipRow}>
      <span className={styles.chip} data-testid="inspector-chip">
        {text}
        {warning !== undefined && <span className={styles.warning}> · {warning}</span>}
      </span>
      {onAction !== undefined && (
        <button
          type="button"
          className={styles.smallButton}
          disabled={disabled}
          aria-label={actionLabel}
          onClick={onAction}
        >
          {action}
        </button>
      )}
    </div>
  );
}

/**
 * Which tokens a field accepts: color fields color tokens, text fields (font,
 * shadow) string tokens, length fields (sizes, padding, gaps, radius, border
 * width, font size, letter spacing) px number tokens, and unitless fields
 * (line height, font weight) unitless number tokens. The style compiler writes
 * a unitless field's number without px, so a px token there (or a unitless
 * one in a length field) would make the wrong CSS.
 */
export type TokenKind = 'color' | 'length' | 'unitless' | 'string';

/** Whether `token` can stand in a field of `kind`. */
export function tokenFits(token: TokenValue, kind: TokenKind): boolean {
  switch (kind) {
    case 'color':
    case 'string':
      return token.type === kind;
    case 'length':
      return token.type === 'number' && token.unit === 'px';
    case 'unitless':
      return token.type === 'number' && token.unit === 'none';
  }
}

export const MISSING_TOKEN_WARNING = '없는 토큰';
export const UNIT_MISMATCH_WARNING = '단위가 맞지 않는 토큰';
export const TYPE_MISMATCH_WARNING = '종류가 맞지 않는 토큰';

/** What the chip of a field of `kind` says about the token it holds; undefined when it fits. */
export function tokenWarning(
  token: TokenValue | undefined,
  kind: TokenKind | undefined,
): string | undefined {
  if (token === undefined) return MISSING_TOKEN_WARNING;
  if (kind === undefined || tokenFits(token, kind)) return undefined;
  const numberField = kind === 'length' || kind === 'unitless';
  return numberField && token.type === 'number' ? UNIT_MISMATCH_WARNING : TYPE_MISMATCH_WARNING;
}

const tokenText = (token: TokenValue): string =>
  token.type === 'number' && token.unit === 'px' ? `${token.value}px` : String(token.value);

/** The fixed value a token stands for in a field of `kind`, or null when it does not fit. */
export function tokenFixedValue(
  token: TokenValue | undefined,
  kind: TokenKind,
): string | number | null {
  if (token === undefined || !tokenFits(token, kind)) return null;
  return token.value;
}

function TokenPicker({
  label,
  kind,
  tokens,
  onPick,
}: {
  label: string;
  kind: TokenKind;
  tokens: CanvasDocument['tokens'];
  onPick: (name: string) => void;
}) {
  const disabled = !useEditingAllowed();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const names = Object.keys(tokens)
    .filter((name) => {
      const token = tokens[name];
      return token !== undefined && tokenFits(token, kind);
    })
    .sort();

  const pick = (name: string) => {
    setOpen(false);
    onPick(name);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const options = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')];
    const current = options.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      options[(current + step + options.length) % options.length]?.focus();
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className={styles.smallButton}
        disabled={disabled}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`${label} 토큰 고르기`}
        onClick={() => setOpen(!open)}
      >
        토큰
      </button>
      {open &&
        (names.length === 0 ? (
          <p id={listId} className={styles.hint}>
            사용할 수 있는 토큰이 없습니다
          </p>
        ) : (
          <ul
            id={listId}
            role="listbox"
            aria-label={`${label} 토큰`}
            className={styles.tokenList}
            onKeyDown={onKeyDown}
          >
            {names.map((name) => (
              <li
                key={name}
                role="option"
                aria-selected={false}
                tabIndex={0}
                className={styles.tokenOption}
                onClick={() => pick(name)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    pick(name);
                  }
                }}
              >
                <span>{name}</span>
                <span className={styles.tokenValue}>{tokenText(tokens[name]!)}</span>
              </li>
            ))}
          </ul>
        ))}
    </>
  );
}

const isRef = (value: unknown, key: 'token' | 'bind'): value is Record<typeof key, string> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Record<string, unknown>)[key] === 'string';

/** `{ bind }`, or `{ bind, sample }` on a data prop; an object with any other key mixed in is not one. */
export const isBind = (value: unknown): value is { bind: string; sample?: unknown } =>
  bindRefOf(value) !== undefined;
export const isToken = (value: unknown): value is { token: string } => isRef(value, 'token');

interface ValueFieldProps<T> {
  field: string;
  label: string;
  /** The value in the document: fixed, `{ token }` or `{ bind }`. */
  value: unknown;
  parse: (text: string) => Parsed<T>;
  /** Gets the parsed fixed value, `{ token }`, or null for "remove". */
  onChange: (value: T | { token: string } | null) => void;
  /** Shows the token button for these tokens; omit for fields that cannot take a token. */
  tokenKind?: TokenKind;
  tokens: CanvasDocument['tokens'];
  overridden?: boolean;
  onReset?: () => void;
  overrideNote?: string;
  /** Where `onChange` writes beyond the node; see CommitInput. */
  target?: string;
  /** A data binding is shown without 연결 해제 (it lives in a layer this field does not edit). */
  bindReadOnly?: boolean;
  /** One line under the field; see Field. */
  note?: string;
}

/**
 * A style or layout value: a text field for a fixed value (plus the token
 * picker when the field takes tokens), or a chip when it holds a token or a
 * data binding.
 */
export function ValueField<T>({
  field,
  label,
  value,
  parse,
  onChange,
  tokenKind,
  tokens,
  overridden,
  onReset,
  overrideNote,
  target,
  bindReadOnly = false,
  note,
}: ValueFieldProps<T>) {
  const id = useId();
  const resetProps = {
    ...(overridden !== undefined && { overridden }),
    ...(onReset && { onReset }),
    ...(overrideNote !== undefined && { overrideNote }),
    ...(note !== undefined && { note }),
  };

  if (isBind(value)) {
    return (
      <Field field={field} label={label} {...resetProps}>
        <Chip
          text={`데이터: ${value.bind}`}
          action="연결 해제"
          actionLabel={`${label} 데이터 연결 해제`}
          onAction={bindReadOnly ? undefined : () => onChange(null)}
        />
      </Field>
    );
  }
  if (isToken(value)) {
    const token = tokens[value.token];
    return (
      <Field field={field} label={label} {...resetProps}>
        <Chip
          text={value.token}
          // A token of the wrong kind or unit is only flagged: the value stays until the user changes it.
          warning={tokenWarning(token, tokenKind)}
          action="토큰 해제"
          actionLabel={`${label} 토큰 해제`}
          onAction={() => onChange(tokenFixedValue(token, tokenKind ?? 'length') as T | null)}
        />
      </Field>
    );
  }
  return (
    <Field field={field} label={label} htmlFor={id} {...resetProps}>
      <div className={styles.valueRow}>
        <CommitInput
          id={id}
          value={value === undefined || value === null ? '' : String(value)}
          parse={parse}
          onCommit={onChange}
          {...(target !== undefined && { target })}
        />
        {tokenKind !== undefined && (
          <TokenPicker
            label={label}
            kind={tokenKind}
            tokens={tokens}
            onPick={(name) => onChange({ token: name })}
          />
        )}
      </div>
    </Field>
  );
}
