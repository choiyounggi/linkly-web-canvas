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

export interface SelectOption {
  label: string;
  value: string;
}

/** The canvas may pass data being edited: keep only well-formed options, never throw. */
const toOptions = (value: unknown): SelectOption[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is SelectOption =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as SelectOption).label === 'string' &&
          typeof (item as SelectOption).value === 'string',
      )
    : [];

export type SelectProps = RootAttributes & {
  label?: string | undefined;
  options?: SelectOption[] | undefined;
  placeholder?: string | undefined;
  name?: string | undefined;
  disabled?: boolean | undefined;
  onChange?: ((value: string) => void) | undefined;
  className?: string | undefined;
};

/** Uncontrolled. With no options it is a disabled select showing only the placeholder. */
export function Select({
  label = '',
  options,
  placeholder = '선택',
  name = '',
  disabled = false,
  onChange,
  className,
  ...rest
}: SelectProps) {
  const id = useId();
  const items = toOptions(options);
  const empty = items.length === 0;
  return (
    <div {...pick(rest, /^data-/)} className={cx('lk-select', className)}>
      {label !== '' && (
        <label className="lk-select__label" htmlFor={id}>
          {label}
        </label>
      )}
      <select
        {...pick(rest, /^aria-/)}
        id={id}
        className="lk-select__control"
        name={name || undefined}
        disabled={disabled || empty}
        defaultValue=""
        onChange={(event) => onChange?.(event.currentTarget.value)}
      >
        <option value="" disabled>
          {placeholder}
        </option>
        {items.map((item, index) => (
          <option key={index} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
    </div>
  );
}
