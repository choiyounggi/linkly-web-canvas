// Copied as-is into exported projects: import nothing but react.
import { useId, type AriaAttributes } from 'react';

/** `data-*` goes on the root (the renderer adds `data-lc-id`), `aria-*` on the form control. */
type RootAttributes = AriaAttributes & {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

const cx = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ');

// Types are not enforced at runtime: copy only the attribute keys matching `pattern`.
const pick = (props: RootAttributes, pattern: RegExp): RootAttributes =>
  Object.fromEntries(Object.entries(props).filter(([key]) => pattern.test(key))) as RootAttributes;

const MIN_ROWS = 1;
const MAX_ROWS = 50;
const DEFAULT_ROWS = 3;

/** Whole numbers in 1–50; anything else (NaN, a value being edited) becomes the default. */
const clampRows = (rows: number): number =>
  Number.isFinite(rows) ? Math.min(MAX_ROWS, Math.max(MIN_ROWS, Math.round(rows))) : DEFAULT_ROWS;

export type TextareaProps = RootAttributes & {
  label?: string | undefined;
  placeholder?: string | undefined;
  name?: string | undefined;
  defaultValue?: string | undefined;
  required?: boolean | undefined;
  disabled?: boolean | undefined;
  /** 1–50. */
  rows?: number | undefined;
  onChange?: ((value: string) => void) | undefined;
  className?: string | undefined;
};

/** Uncontrolled: `defaultValue` sets the starting text only. */
export function Textarea({
  label = '',
  placeholder = '',
  name = '',
  defaultValue = '',
  required = false,
  disabled = false,
  rows = DEFAULT_ROWS,
  onChange,
  className,
  ...rest
}: TextareaProps) {
  const id = useId();
  return (
    <div {...pick(rest, /^data-/)} className={cx('lk-textarea', className)}>
      {label !== '' && (
        <label className="lk-textarea__label" htmlFor={id}>
          {label}
        </label>
      )}
      <textarea
        {...pick(rest, /^aria-/)}
        id={id}
        className="lk-textarea__control"
        rows={clampRows(rows)}
        name={name || undefined}
        placeholder={placeholder || undefined}
        defaultValue={defaultValue}
        required={required}
        disabled={disabled}
        onChange={(event) => onChange?.(event.currentTarget.value)}
      />
    </div>
  );
}
