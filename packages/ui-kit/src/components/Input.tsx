// Copied as-is into exported projects: import nothing but react.
import { useId, type AriaAttributes } from 'react';

/** Spread onto the root element; the renderer adds `data-lc-id`. */
type RootAttributes = AriaAttributes & {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

const cx = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ');

export type InputProps = RootAttributes & {
  label?: string;
  placeholder?: string;
  type?: 'text' | 'email' | 'password' | 'number' | 'tel' | 'url';
  name?: string;
  defaultValue?: string;
  required?: boolean;
  disabled?: boolean;
  onChange?: (value: string) => void;
  className?: string;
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
    <div {...rest} className={cx('lk-input', className)}>
      {label !== '' && (
        <label className="lk-input__label" htmlFor={id}>
          {label}
        </label>
      )}
      <input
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
