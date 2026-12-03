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

export type InputProps = RootAttributes & {
  label?: string | undefined;
  placeholder?: string | undefined;
  type?: 'text' | 'email' | 'password' | 'number' | 'tel' | 'url' | undefined;
  name?: string | undefined;
  defaultValue?: string | undefined;
  required?: boolean | undefined;
  disabled?: boolean | undefined;
  onChange?: ((value: string) => void) | undefined;
  className?: string | undefined;
};

/** Uncontrolled: `defaultValue` sets the starting text only. */
export function Input({
  label = '',
  placeholder = '',
  type = 'text',
  name = '',
  defaultValue = '',
  required = false,
  disabled = false,
  onChange,
  className,
  ...rest
}: InputProps) {
  const id = useId();
  return (
    <div {...pick(rest, /^data-/)} className={cx('lk-input', className)}>
      {label !== '' && (
        <label className="lk-input__label" htmlFor={id}>
          {label}
        </label>
      )}
      <input
        {...pick(rest, /^aria-/)}
        id={id}
        className="lk-input__control"
        type={type}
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
